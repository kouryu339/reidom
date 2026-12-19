#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif

#include "EngineServer.h"

#include <juce_core/juce_core.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <iostream>
#include <memory>
#include <thread>

#include "../core/ReidomEngine.h"
#include "../protocol/JsonUtils.h"

namespace reidom::engine {

namespace {
constexpr int kMaxRequestBytes = 16 * 1024 * 1024;

bool matchesToken(const juce::String& expected, const juce::String& received) {
    const auto size = expected.getNumBytesAsUTF8();
    if (received.getNumBytesAsUTF8() != size) return false;
    unsigned int difference = 0;
    for (size_t i = 0; i < size; ++i)
        difference |= static_cast<unsigned char>(expected.toRawUTF8()[i] ^ received.toRawUTF8()[i]);
    return difference == 0;
}
}

juce::String readRequest(juce::StreamingSocket& socket) {
    juce::MemoryOutputStream stream;
    std::array<char, 8192> buffer{};
    while (stream.getDataSize() < kMaxRequestBytes) {
        if (socket.waitUntilReady(true, 5000) <= 0)
            break;
        const auto count = socket.read(buffer.data(), static_cast<int>(buffer.size()), false);
        if (count <= 0)
            break;
        stream.write(buffer.data(), static_cast<size_t>(count));
        if (std::find(buffer.begin(), buffer.begin() + count, '\n') != buffer.begin() + count)
            break;
    }
    return stream.toString().upToFirstOccurrenceOf("\n", false, false).trim();
}

bool writeResponse(juce::StreamingSocket& socket, const juce::String& response) {
    const auto* data = response.toRawUTF8();
    auto remaining = static_cast<int>(response.getNumBytesAsUTF8());
    while (remaining > 0) {
        if (socket.waitUntilReady(false, 5000) <= 0)
            return false;
        const auto written = socket.write(data, remaining);
        if (written <= 0)
            return false;
        data += written;
        remaining -= written;
    }
    return true;
}

int runServer(int port, uint32_t parentPid) {
    const auto token = juce::SystemStats::getEnvironmentVariable("REIDOM_ENGINE_TOKEN", "");
    const auto library = juce::SystemStats::getEnvironmentVariable("REIDOM_LIBRARY_DIR", "");
    juce::InterProcessLock libraryWriter("reidom-library-" + juce::String(library.toLowerCase().hashCode64()));
    if (library.isNotEmpty() && !libraryWriter.enter(0)) {
        std::cerr << "Reidom project library is already open" << std::endl;
        return 2;
    }
    ReidomEngine engine;
    juce::StreamingSocket listener;
    if (!listener.createListener(port, "127.0.0.1")) {
        std::cerr << "Could not listen on 127.0.0.1:" << port << std::endl;
        return 2;
    }
    std::cout << "reidom-engine ready 127.0.0.1:" << port << std::endl;
    std::jthread parentWatcher;
    std::atomic_bool parentGone{false};
#if JUCE_WINDOWS
    if (parentPid != 0) {
        if (const auto parent = OpenProcess(SYNCHRONIZE, FALSE, parentPid)) {
            parentWatcher = std::jthread([parent, &parentGone](std::stop_token stopToken) {
                while (!stopToken.stop_requested()) {
                    if (WaitForSingleObject(parent, 250) == WAIT_OBJECT_0) {
                        parentGone.store(true);
                        break;
                    }
                }
                CloseHandle(parent);
            });
        }
    }
#else
    juce::ignoreUnused(parentPid);
#endif
    auto nextAudioCheck = std::chrono::steady_clock::now() + std::chrono::seconds(1);
    std::atomic_bool importing{false};
    std::jthread importer;
    std::atomic_bool reviewing{false};
    std::jthread reviewer;
    while (!engine.shouldStop() && !parentGone.load()) {
        const auto now = std::chrono::steady_clock::now();
        if (now >= nextAudioCheck) {
            engine.pollSystemAudioOutput();
            nextAudioCheck = std::chrono::steady_clock::now() + std::chrono::seconds(1);
        }
        if (listener.waitUntilReady(true, 250) <= 0)
            continue;
        std::unique_ptr<juce::StreamingSocket> client(listener.waitForNextConnection());
        if (client == nullptr)
            continue;
        juce::var request;
        const auto parseResult = juce::JSON::parse(readRequest(*client), request);
        const auto authorized = token.isEmpty() || matchesToken(token, stringProperty(request, "_token"));
        const auto method = stringProperty(request,"method");
        const bool review=method=="document.audio_review" || method=="agent.audio_review";
        if (authorized && parseResult.wasOk() && (review || method=="sources.import" || method=="agent.import_sound_source")) {
            auto& busy=review?reviewing:importing;
            auto& worker=review?reviewer:importer;
            if (busy.exchange(true)) {
                writeResponse(*client,review?
                    "{\"ok\":false,\"error\":{\"code\":\"review_busy\",\"message\":\"Wait for the current audio review to finish\"}}\n":
                    "{\"ok\":false,\"error\":{\"code\":\"import_busy\",\"message\":\"Wait for the current sound import to finish\"}}\n");
                continue;
            }
            worker=std::jthread([&engine,&busy,request,connection=std::move(client)] {
                const auto result=engine.handle(request);
                writeResponse(*connection,juce::JSON::toString(result,true)+"\n");
                connection->close();
                busy.store(false);
            });
            continue;
        }
        auto response = !authorized
            ? object({{"ok", false}, {"error", object({{"code", "unauthorized"}, {"message", "Desktop engine authentication required"}})}})
            : parseResult.wasOk()
            ? engine.handle(request)
            : object({{"ok", false}, {"error", object({{"code", "invalid_json"}, {"message", parseResult.getErrorMessage()}})}});
        if (method == "engine.health" && boolProperty(response,"ok"))
            if (auto* health = property(response, "result").getDynamicObject())
                health->setProperty("desktop_authenticated", token.isNotEmpty());
        if (parseResult.wasOk() && boolProperty(response,"ok") && method != "engine.health" && method != "transport.state" && method != "audio.telemetry" && method != "notes.audition" && method != "instrument.audition" && !method.startsWith("practice.") && !method.startsWith("render.") && method != "project.render_wav" && !method.startsWith("agent.") && !method.startsWith("document."))
            engine.handle(object({{"method", "document.publish"}}));
        const auto encoded = juce::JSON::toString(response, true) + "\n";
        writeResponse(*client, encoded);
        client->close();
    }
    listener.close();
    return 0;
}

}  // namespace reidom::engine
