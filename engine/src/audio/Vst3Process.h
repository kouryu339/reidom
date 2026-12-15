#pragma once

#include <juce_core/juce_core.h>
#include <memory>

namespace reidom::audio {

class Vst3Process {
public:
    Vst3Process();
    ~Vst3Process();
    bool start(const juce::File& directory);
    bool running() const;
    bool wait(int milliseconds) const;
    bool kill();
private:
    struct Native;
    std::unique_ptr<Native> native_;
};
}
