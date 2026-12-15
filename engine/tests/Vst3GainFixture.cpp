#include <juce_audio_processors/juce_audio_processors.h>

namespace {
class GainFixture final : public juce::AudioProcessor {
public:
    GainFixture() : AudioProcessor(BusesProperties().withInput("In",juce::AudioChannelSet::stereo(),true)
        .withOutput("Out",juce::AudioChannelSet::stereo(),true)) {
        addParameter(gain=new juce::AudioParameterFloat(juce::ParameterID{"gain",1},"Gain",0.0f,1.0f,.5f));
        setLatencySamples(delaySamples);
    }
    void prepareToPlay(double, int) override { reset(); }
    void reset() override { history={}; cursor=0; }
    void releaseResources() override {}
    void processBlock(juce::AudioBuffer<float>& audio,juce::MidiBuffer&) override {
        for (int sample=0;sample<audio.getNumSamples();++sample) {
            for (int ch=0;ch<2;++ch) {
                const auto before=history[ch][cursor];
                history[ch][cursor]=audio.getSample(ch,sample);
                audio.setSample(ch,sample,before*gain->get());
            }
            cursor=(cursor+1)%delaySamples;
        }
    }
    bool isBusesLayoutSupported(const BusesLayout& layouts) const override {
        return layouts.getMainInputChannelSet()==juce::AudioChannelSet::stereo() &&
            layouts.getMainOutputChannelSet()==juce::AudioChannelSet::stereo();
    }
    const juce::String getName() const override { return "Reidom Gain Fixture"; }
    bool acceptsMidi() const override { return false; }
    bool producesMidi() const override { return false; }
    double getTailLengthSeconds() const override { return 0; }
    bool hasEditor() const override { return true; }
    juce::AudioProcessorEditor* createEditor() override { return new juce::GenericAudioProcessorEditor(*this); }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram(int) override {}
    const juce::String getProgramName(int) override { return {}; }
    void changeProgramName(int, const juce::String&) override {}
    void getStateInformation(juce::MemoryBlock& state) override {
        juce::MemoryOutputStream out(state,false);
        out.writeFloat(gain->get());
    }
    void setStateInformation(const void* bytes, int size) override {
        if (size!=4) return;
        juce::MemoryInputStream input(bytes,static_cast<std::size_t>(size),false);
        const auto value=input.readFloat();
        if (std::isfinite(value) && value>=0 && value<=1) gain->setValueNotifyingHost(value);
    }
private:
    static constexpr int delaySamples=32;
    std::array<std::array<float,delaySamples>,2> history{};
    int cursor=0;
    juce::AudioParameterFloat* gain=nullptr;
};
}
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new GainFixture; }
