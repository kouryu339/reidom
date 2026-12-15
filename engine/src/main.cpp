#include <juce_core/juce_core.h>

#include <cstdint>
#include <iostream>

#include "core/ReidomEngine.h"
#include "audio/Vst3Worker.h"
#include "audio/Vst3Live.h"
#include "server/EngineServer.h"

static int runMain(const juce::StringArray& arguments) {
    juce::ScopedJuceInitialiser_GUI juceInitialiser;
    if (arguments.size()==2 && arguments[0]=="--vst3-live")
        return reidom::audio::runVst3Live(juce::File(arguments[1]));
    if (arguments.size()==3 && (arguments[0]=="--vst3-test" || arguments[0]=="--vst3-instrument-test"))
        return reidom::audio::Vst3Live::verifyFixture(arguments[1],arguments[2],arguments[0]=="--vst3-instrument-test") ? 0 : 1;
    if (arguments.size()==3 && arguments[0]=="--vst3-worker")
        return reidom::audio::runVst3Worker(juce::File(arguments[1]),juce::File(arguments[2]));
    if (arguments[0]=="--self-test") {
        reidom::engine::ReidomEngine engine;
        const auto passed = engine.selfTest();
        std::cout << (passed ? "reidom-engine self-test passed" : "reidom-engine self-test failed") << std::endl;
        return passed ? 0 : 1;
    }
    auto port = reidom::engine::kDefaultPort;
    uint32_t parentPid = 0;
    for (int index = 0; index + 1 < arguments.size(); index += 2) {
        const auto& option = arguments[index];
        if (option == "--port")
            port = arguments[index+1].getIntValue();
        else if (option == "--parent-pid")
            parentPid = static_cast<uint32_t>(arguments[index+1].getLargeIntValue());
    }
    return reidom::engine::runServer(port, parentPid);
}

#if JUCE_WINDOWS
int wmain(int argc, wchar_t* argv[]) {
#else
int main(int argc, char* argv[]) {
#endif
    juce::StringArray arguments;
    for (int i=1;i<argc;++i) arguments.add(juce::String(argv[i]));
    return runMain(arguments);
}
