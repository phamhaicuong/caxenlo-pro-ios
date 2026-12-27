/* Maskfish Pro ARM64 iOS Framework Bridge (C ABI, -fvisibility=hidden) */
#include "stream_bridge.hpp"

#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unistd.h>

#define CX_EXPORT __attribute__((visibility("default")))

#include "embedded.h"

namespace jq {
int uci_loop(int argc, char** argv);
EmbeddedNet embedded_net() { return {nullptr, 0}; }
}

namespace {
std::mutex g_mu;
std::unique_ptr<caxenlo::QueueInputBuf> g_in;
std::unique_ptr<caxenlo::LineOutputBuf> g_out;
std::thread g_thr;
std::atomic<bool> g_running{false};
}

extern "C" {

CX_EXPORT int cx_engine_start(const char* workDir, caxenlo::OutputCallback cb, void* ctx) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_running.load()) return 0;
    g_in = std::make_unique<caxenlo::QueueInputBuf>();
    g_out = std::make_unique<caxenlo::LineOutputBuf>(cb, ctx);
    g_running.store(true);
    std::string dir = workDir ? workDir : "";

    g_thr = std::thread([dir]() {
        try {
            if (!dir.empty()) ::chdir(dir.c_str());
            caxenlo::ScopedStdioRedirect redir(g_in.get(), g_out.get());
            std::string arg0 = dir.empty() ? "maskfish" : (dir + "/maskfish");
            char* argv[] = { const_cast<char*>(arg0.c_str()), nullptr };
            jq::uci_loop(1, argv);
        } catch (const std::exception& e) {
            if (g_out) {
                std::string msg = std::string("info string ERROR maskfish: ") + e.what() + "\n";
                g_out->sputn(msg.c_str(), static_cast<std::streamsize>(msg.size()));
            }
        } catch (...) {}
        g_running.store(false);
    });
    return 1;
}

CX_EXPORT void cx_engine_send(const char* cmd) {
    if (!cmd) return;
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_in && g_running.load()) {
        g_in->pushLine(cmd);
    }
}

CX_EXPORT void cx_engine_stop_and_join(void) {
    std::thread t;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_in) {
            g_in->pushLine("stop");
            g_in->pushLine("quit");
            g_in->close();
        }
        if (g_thr.joinable()) t = std::move(g_thr);
    }
    if (t.joinable()) t.join();
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_in.reset();
        g_out.reset();
        g_running.store(false);
    }
}

} // extern "C"
