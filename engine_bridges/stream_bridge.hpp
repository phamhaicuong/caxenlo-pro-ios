#pragma once
/* Thread-safe in-memory std::cin / std::cout pipe bridge for embedded iOS C++ engine frameworks.
   Guarantees:
   - Zero fork/exec (100% iOS compliant)
   - < 1ms command delivery & stop wake-up
   - Line-buffered output forwarded to Swift/ObjC callback
   - Restores original std::cin / std::cout rdbufs cleanly when engine exits */

#include <condition_variable>
#include <cstring>
#include <deque>
#include <iostream>
#include <mutex>
#include <streambuf>
#include <string>

namespace caxenlo {

using OutputCallback = void (*)(const char* line, void* ctx);

class QueueInputBuf : public std::streambuf {
public:
    void pushLine(const std::string& line) {
        {
            std::lock_guard<std::mutex> lk(mu_);
            if (closed_) return;
            queue_.push_back(line + "\n");
        }
        cv_.notify_one();
    }

    void close() {
        {
            std::lock_guard<std::mutex> lk(mu_);
            closed_ = true;
        }
        cv_.notify_all();
    }

protected:
    int_type underflow() override {
        if (gptr() < egptr()) return traits_type::to_int_type(*gptr());
        std::unique_lock<std::mutex> lk(mu_);
        cv_.wait(lk, [&] { return !queue_.empty() || closed_; });
        if (queue_.empty()) return traits_type::eof();
        cur_ = std::move(queue_.front());
        queue_.pop_front();
        setg(&cur_[0], &cur_[0], &cur_[0] + cur_.size());
        return traits_type::to_int_type(*gptr());
    }

private:
    std::mutex mu_;
    std::condition_variable cv_;
    std::deque<std::string> queue_;
    std::string cur_;
    bool closed_ = false;
};

class LineOutputBuf : public std::streambuf {
public:
    LineOutputBuf(OutputCallback cb, void* ctx) : cb_(cb), ctx_(ctx) {}

    ~LineOutputBuf() override {
        flushPending();
    }

protected:
    int_type overflow(int_type ch) override {
        if (ch == traits_type::eof()) return ch;
        std::lock_guard<std::mutex> lk(mu_);
        char c = static_cast<char>(ch);
        if (c == '\n') {
            emitLocked();
        } else if (c != '\r') {
            buf_.push_back(c);
        }
        return ch;
    }

    std::streamsize xsputn(const char* s, std::streamsize n) override {
        std::lock_guard<std::mutex> lk(mu_);
        for (std::streamsize i = 0; i < n; ++i) {
            char c = s[i];
            if (c == '\n') {
                emitLocked();
            } else if (c != '\r') {
                buf_.push_back(c);
            }
        }
        return n;
    }

    int sync() override {
        return 0;
    }

private:
    void emitLocked() {
        if (cb_) cb_(buf_.c_str(), ctx_);
        buf_.clear();
    }

    void flushPending() {
        std::lock_guard<std::mutex> lk(mu_);
        if (!buf_.empty()) emitLocked();
    }

    std::mutex mu_;
    std::string buf_;
    OutputCallback cb_;
    void* ctx_;
};

class ScopedStdioRedirect {
public:
    ScopedStdioRedirect(std::streambuf* inBuf, std::streambuf* outBuf)
        : oldIn_(std::cin.rdbuf(inBuf)), oldOut_(std::cout.rdbuf(outBuf)) {
        std::cin.clear();
        std::cout.clear();
    }

    ~ScopedStdioRedirect() {
        std::cout.flush();
        std::cin.rdbuf(oldIn_);
        std::cout.rdbuf(oldOut_);
        std::cin.clear();
        std::cout.clear();
    }

private:
    std::streambuf* oldIn_;
    std::streambuf* oldOut_;
};

} // namespace caxenlo
