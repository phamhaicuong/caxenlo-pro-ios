import Foundation
import Darwin

/// Strict Single-Active-Engine Manager for 4 Embedded ARM64 C++ Engine Frameworks + Optional Remote UCI WebSocket Server.
/// Guarantees ONLY ONE native engine runs at a time, freeing Hash/Threads cleanly when switching game tables.
final class EngineManager: NSObject, URLSessionWebSocketDelegate {
    static let shared = EngineManager()

    typealias COutputCallback = @convention(c) (UnsafePointer<CChar>?, UnsafeMutableRawPointer?) -> Void
    private typealias FnStart = @convention(c) (UnsafePointer<CChar>?, COutputCallback?, UnsafeMutableRawPointer?) -> Int32
    private typealias FnSend = @convention(c) (UnsafePointer<CChar>?) -> Void
    private typealias FnStopJoin = @convention(c) () -> Void

    private struct LoadedFramework {
        let handle: UnsafeMutableRawPointer
        let start: FnStart
        let send: FnSend
        let stopJoin: FnStopJoin
    }

    private let queue = DispatchQueue(label: "com.caxenlo.pro.engine", qos: .userInteractive)
    private var loadedCache: [String: LoadedFramework] = [:]
    private var activeKind: String = "none"
    private var activeFramework: LoadedFramework?
    private var activeGeneration: UInt64 = 0

    // Optional Remote UCI WebSocket Server (for 32-128 core PC/VPS upgrade)
    private var remoteURL: String = ""
    private var wsSession: URLSession?
    private var wsTask: URLSessionWebSocketTask?
    private var wsConnected: Bool = false

    /// Delivered on main thread: (engineKind, line)
    var onEngineLine: ((String, String) -> Void)?
    var onEngineStatus: ((String, String) -> Void)?

    private override init() {
        super.init()
    }

    func setRemoteServer(_ urlStr: String) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let trimmed = urlStr.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed == self.remoteURL { return }
            self.disconnectRemoteLocked()
            self.remoteURL = trimmed
            if !trimmed.isEmpty {
                self.connectRemoteLocked(trimmed)
            }
        }
    }

    func switchEngine(kind: String, threads: Int, hashMb: Int) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let cleanKind = kind.lowercased()
            if cleanKind == self.activeKind && self.activeFramework != nil {
                self.applyOptionsLocked(kind: cleanKind, threads: threads, hashMb: hashMb)
                return
            }

            // 1. Stop & join previous engine completely so Hash TT & std::cin/cout are 100% freed!
            self.stopActiveLocked()
            if cleanKind == "none" {
                self.emitStatus("none", "Chờ vào bàn...")
                return
            }

            // 2. Load requested framework lazily via dlopen
            guard let fw = self.loadFrameworkLocked(kind: cleanKind) else {
                self.emitStatus(cleanKind, "Lỗi nạp " + cleanKind)
                return
            }

            let workDir = self.bundleWorkDir(for: cleanKind)
            self.activeKind = cleanKind
            self.activeFramework = fw
            self.activeGeneration &+= 1
            let gen = self.activeGeneration

            // Encode generation + kind in a retained context box? Better: use self pointer (singleton!)
            let cb: COutputCallback = { cStr, _ in
                guard let cStr = cStr else { return }
                let line = String(cString: cStr)
                EngineManager.shared.handleNativeLine(line)
            }

            let started = workDir.withCString { cDir in
                fw.start(cDir, cb, nil)
            }
            guard started != 0 else {
                self.activeFramework = nil
                self.activeKind = "none"
                self.emitStatus(cleanKind, "Lỗi khởi động " + cleanKind)
                return
            }

            // 3. Configure ULTRA MAX options immediately after start
            if gen == self.activeGeneration {
                self.bootstrapEngineLocked(kind: cleanKind, workDir: workDir, threads: threads, hashMb: hashMb)
            }
        }
    }

    func sendCommand(_ cmd: String) {
        queue.async { [weak self] in
            guard let self = self else { return }
            if self.wsConnected, let task = self.wsTask, self.activeKind != "rapfi" {
                task.send(.string(cmd)) { _ in }
                return
            }
            guard let fw = self.activeFramework else { return }
            // Support multi-line payloads (e.g. Rapfi BOARD\n...\nDONE)
            for part in cmd.components(separatedBy: "\n") {
                let line = part.trimmingCharacters(in: .whitespacesAndNewlines)
                if line.isEmpty { continue }
                line.withCString { cLine in
                    fw.send(cLine)
                }
            }
        }
    }

    func shutdownActive() {
        queue.sync {
            self.disconnectRemoteLocked()
            self.stopActiveLocked()
        }
    }

    // MARK: - Private Engine Lifecycle

    private func handleNativeLine(_ line: String) {
        let kind = self.activeKind
        DispatchQueue.main.async { [weak self] in
            self?.onEngineLine?(kind, line)
        }
    }

    private func emitStatus(_ kind: String, _ msg: String) {
        DispatchQueue.main.async { [weak self] in
            self?.onEngineStatus?(kind, msg)
        }
    }

    private func stopActiveLocked() {
        if let fw = self.activeFramework {
            fw.stopJoin()
        }
        self.activeFramework = nil
        self.activeKind = "none"
    }

    private func frameworkName(for kind: String) -> String? {
        switch kind {
        case "pikafish": return "PikafishEngine"
        case "maskfish": return "MaskfishEngine"
        case "abjchess": return "ABJChessEngine"
        case "rapfi": return "RapfiEngine"
        default: return nil
        }
    }

    private func bundleWorkDir(for kind: String) -> String {
        let base = Bundle.main.resourcePath ?? ""
        return base + "/BundledEngines/" + kind
    }

    private func loadFrameworkLocked(kind: String) -> LoadedFramework? {
        if let cached = loadedCache[kind] { return cached }
        guard let name = frameworkName(for: kind),
              let fwRoot = Bundle.main.privateFrameworksPath else { return nil }
        let fullPath = fwRoot + "/\(name).framework/\(name)"
        guard let handle = dlopen(fullPath, RTLD_NOW | RTLD_LOCAL) else {
            let err = dlerror().map { String(cString: $0) } ?? "dlopen failed"
            NSLog("[CaxenloPRO] dlopen %@ failed: %@", fullPath, err)
            return nil
        }
        guard let pStart = dlsym(handle, "cx_engine_start"),
              let pSend = dlsym(handle, "cx_engine_send"),
              let pStop = dlsym(handle, "cx_engine_stop_and_join") else {
            NSLog("[CaxenloPRO] Missing symbols in %@", name)
            return nil
        }
        let loaded = LoadedFramework(
            handle: handle,
            start: unsafeBitCast(pStart, to: FnStart.self),
            send: unsafeBitCast(pSend, to: FnSend.self),
            stopJoin: unsafeBitCast(pStop, to: FnStopJoin.self)
        )
        loadedCache[kind] = loaded
        return loaded
    }

    private func sendRawLocked(_ line: String) {
        guard let fw = self.activeFramework else { return }
        line.withCString { fw.send($0) }
    }

    private func bootstrapEngineLocked(kind: String, workDir: String, threads: Int, hashMb: Int) {
        let t = max(1, min(6, threads))
        let h = max(16, min(1024, hashMb))
        if kind == "rapfi" {
            let memBytes = UInt64(max(64, min(512, h))) * 1024 * 1024
            sendRawLocked("START 15")
            sendRawLocked("INFO thread_num \(t)")
            sendRawLocked("INFO max_memory \(memBytes)")
            sendRawLocked("INFO rule 0")
            sendRawLocked("INFO ponder 1")
            emitStatus("rapfi", "Rapfi ARM64 \(t)T")
            return
        }

        sendRawLocked("uci")
        if kind == "pikafish" {
            sendRawLocked("setoption name EvalFile value \(workDir)/pikafish.nnue")
            sendRawLocked("setoption name Move Overhead value 0")
            sendRawLocked("setoption name Ponder value true")
        } else if kind == "maskfish" {
            sendRawLocked("setoption name EvalFile value \(workDir)/maskfish.nnue")
            sendRawLocked("setoption name Ponder value true")
        } else if kind == "abjchess" {
            sendRawLocked("setoption name EvalFile value \(workDir)/abjchess.nnue")
            sendRawLocked("setoption name Ponder value true")
        }
        sendRawLocked("setoption name Threads value \(t)")
        sendRawLocked("setoption name Hash value \(h)")
        sendRawLocked("isready")
    }

    private func applyOptionsLocked(kind: String, threads: Int, hashMb: Int) {
        let t = max(1, min(6, threads))
        let h = max(16, min(1024, hashMb))
        if kind == "rapfi" {
            let memBytes = UInt64(max(64, min(512, h))) * 1024 * 1024
            sendRawLocked("INFO thread_num \(t)")
            sendRawLocked("INFO max_memory \(memBytes)")
            return
        }
        sendRawLocked("stop")
        sendRawLocked("setoption name Threads value \(t)")
        sendRawLocked("setoption name Hash value \(h)")
        sendRawLocked("isready")
    }

    // MARK: - Optional Remote WebSocket UCI Server

    private func connectRemoteLocked(_ urlStr: String) {
        guard let url = URL(string: urlStr) else { return }
        let session = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
        let task = session.webSocketTask(with: url)
        self.wsSession = session
        self.wsTask = task
        task.resume()
        receiveRemoteLoop(task)
    }

    private func disconnectRemoteLocked() {
        wsConnected = false
        wsTask?.cancel(with: .normalClosure, reason: nil)
        wsTask = nil
        wsSession?.invalidateAndCancel()
        wsSession = nil
    }

    private func receiveRemoteLoop(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success(let msg):
                if case .string(let text) = msg {
                    for line in text.components(separatedBy: "\n") {
                        let l = line.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !l.isEmpty { self.handleNativeLine(l) }
                    }
                }
                self.receiveRemoteLoop(task)
            case .failure:
                self.queue.async {
                    self.wsConnected = false
                    self.emitStatus(self.activeKind, "Remote UCI ngắt — dùng A16")
                }
            }
        }
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        queue.async {
            self.wsConnected = true
            self.emitStatus(self.activeKind, "Remote UCI Connected")
        }
    }
}
