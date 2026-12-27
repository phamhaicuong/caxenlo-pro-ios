import UIKit
import WebKit

final class WebViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    private var webView: WKWebView!
    private let urlDefaultsKey = "caxenlo_saved_game_url"
    private let defaultGameURL = "https://cotuong.zagoo.vn"

    override var prefersStatusBarHidden: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.websiteDataStore = .default()
        config.preferences.javaScriptCanOpenWindowsAutomatically = true

        let ucc = WKUserContentController()
        ucc.add(self, name: "caxenloNative")

        if let jsPath = Bundle.main.path(forResource: "caxenlo_ios_bridge", ofType: "js"),
           let jsCode = try? String(contentsOfFile: jsPath, encoding: .utf8) {
            let script = WKUserScript(
                source: jsCode,
                injectionTime: .atDocumentEnd,
                forMainFrameOnly: true
            )
            ucc.addUserScript(script)
        }
        config.userContentController = ucc

        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.customUserAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1"
        view.addSubview(webView)

        // Wire Native C++ Engine output -> JS (< 1ms dispatch!)
        EngineManager.shared.onEngineLine = { [weak self] kind, line in
            self?.deliverToJS(fn: "__caxenloOnEngineLine", arg1: kind, arg2: line)
        }
        EngineManager.shared.onEngineStatus = { [weak self] kind, msg in
            self?.deliverToJS(fn: "__caxenloOnEngineStatus", arg1: kind, arg2: msg)
        }

        let startURL = UserDefaults.standard.string(forKey: urlDefaultsKey) ?? defaultGameURL
        loadURL(startURL)
    }

    private func loadURL(_ urlStr: String) {
        let trimmed = urlStr.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed.isEmpty ? defaultGameURL : trimmed) else { return }
        webView.load(URLRequest(url: url))
    }

    private func deliverToJS(fn: String, arg1: String, arg2: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: [arg1, arg2], options: []),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "if(window.\(fn)){var _a=\(json);window.\(fn)(_a[0],_a[1]);}"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    // MARK: - JS -> Native Bridge

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "caxenloNative",
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }

        switch action {
        case "switchEngine":
            let kind = (body["kind"] as? String) ?? "none"
            let threads = (body["threads"] as? Int) ?? 6
            let hashMb = (body["hashMb"] as? Int) ?? 512
            EngineManager.shared.switchEngine(kind: kind, threads: threads, hashMb: hashMb)

        case "send":
            if let cmd = body["cmd"] as? String {
                EngineManager.shared.sendCommand(cmd)
            }

        case "setRemote":
            let url = (body["url"] as? String) ?? ""
            EngineManager.shared.setRemoteServer(url)

        case "openUrlPrompt":
            showUrlAlert()

        case "reload":
            webView.reload()

        default:
            break
        }
    }

    private func showUrlAlert() {
        let current = webView.url?.absoluteString ?? (UserDefaults.standard.string(forKey: urlDefaultsKey) ?? defaultGameURL)
        let alert = UIAlertController(
            title: "Đường dẫn Game",
            message: "Dán link cotuong.zagoo.vn (hoặc link có zgsk) để lưu vĩnh viễn:",
            preferredStyle: .alert
        )
        alert.addTextField { tf in
            tf.text = current
            tf.placeholder = "https://cotuong.zagoo.vn/..."
            tf.clearButtonMode = .whileEditing
            tf.autocapitalizationType = .none
            tf.autocorrectionType = .no
        }
        alert.addAction(UIAlertAction(title: "Hủy", style: .cancel))
        alert.addAction(UIAlertAction(title: "Mặc định", style: .default) { [weak self] _ in
            guard let self = self else { return }
            UserDefaults.standard.removeObject(forKey: self.urlDefaultsKey)
            self.loadURL(self.defaultGameURL)
        })
        alert.addAction(UIAlertAction(title: "Mở & Lưu", style: .default) { [weak self] _ in
            guard let self = self, let text = alert.textFields?.first?.text else { return }
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                UserDefaults.standard.set(trimmed, forKey: self.urlDefaultsKey)
                self.loadURL(trimmed)
            }
        })
        present(alert, animated: true)
    }

    // MARK: - WKNavigationDelegate & WKUIDelegate (keep OAuth / Zalo login seamless!)

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        let scheme = (url.scheme ?? "").lowercased()
        if scheme != "http" && scheme != "https" && scheme != "about" && scheme != "blob" && scheme != "data" {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
            webView.load(URLRequest(url: url))
        }
        return nil
    }
}
