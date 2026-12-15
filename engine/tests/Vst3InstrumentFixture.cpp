#include <juce_audio_processors/juce_audio_processors.h>
namespace {
class MidiFixture final : public juce::AudioProcessor {
public:
    MidiFixture() : AudioProcessor(BusesProperties().withOutput("Out",juce::AudioChannelSet::mono(),true)) {}
    void prepareToPlay(double,int) override { reset(); }
    void reset() override { level=0; }
    void releaseResources() override {}
    void processBlock(juce::AudioBuffer<float>& audio,juce::MidiBuffer& midi) override {
        auto* out=audio.getWritePointer(0);
        int frame=0;
        for (const auto event : midi) {
            const auto at=juce::jlimit(frame,audio.getNumSamples(),event.samplePosition);
            std::fill(out+frame,out+at,level);
            frame=at;
            const auto message=event.getMessage();
            if (message.isNoteOn()) level=static_cast<float>(message.getVelocity()) / 512.0f;
            if (message.isNoteOff() || message.isAllNotesOff() || message.isAllSoundOff()) level=0;
        }
        std::fill(out+frame,out+audio.getNumSamples(),level);
    }
    bool isBusesLayoutSupported(const BusesLayout& layout) const override {
        return layout.getMainInputChannelSet().isDisabled() && layout.getMainOutputChannelSet()==juce::AudioChannelSet::mono();
    }
    const juce::String getName() const override { return "Reidom MIDI Fixture"; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    double getTailLengthSeconds() const override { return 0; }
    bool hasEditor() const override { return false; }
    juce::AudioProcessorEditor* createEditor() override { return nullptr; }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram(int) override {}
    const juce::String getProgramName(int) override { return {}; }
    void changeProgramName(int,const juce::String&) override {}
    void getStateInformation(juce::MemoryBlock&) override {}
    void setStateInformation(const void*,int) override {}
private:
    float level=0;
};
}
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new MidiFixture; }
