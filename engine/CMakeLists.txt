cmake_minimum_required(VERSION 3.22)

project(ReidomEngine VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(MSVC)
    # Probe in the build shell's code page, not a stale cached locale.
    file(WRITE "${CMAKE_BINARY_DIR}/include-prefix-probe.cpp" "#include <stddef.h>\n")
    execute_process(COMMAND "${CMAKE_CXX_COMPILER}" /nologo /showIncludes /c
        "${CMAKE_BINARY_DIR}/include-prefix-probe.cpp"
        "/Fo${CMAKE_BINARY_DIR}/include-prefix-probe.obj"
        OUTPUT_VARIABLE include_output ERROR_VARIABLE include_error ENCODING NONE)
    string(REGEX MATCH "([^:\r\n]+:[^:\r\n]+:)[ \t]+[A-Za-z]:[/\\\\]"
        include_match "${include_output}${include_error}")
    if(NOT include_match)
        message(FATAL_ERROR "Cannot detect MSVC /showIncludes prefix; run the build script in a UTF-8 shell.")
    endif()
    set(CMAKE_CL_SHOWINCLUDES_PREFIX "${CMAKE_MATCH_1}")
    set(CMAKE_CXX_CL_SHOWINCLUDES_PREFIX "${CMAKE_CL_SHOWINCLUDES_PREFIX}")
    set(CMAKE_C_CL_SHOWINCLUDES_PREFIX "${CMAKE_CL_SHOWINCLUDES_PREFIX}")
endif()

set(JUCE_PATH "${CMAKE_CURRENT_LIST_DIR}/../third_party/JUCE" CACHE PATH "Path to JUCE")
if(NOT EXISTS "${JUCE_PATH}/CMakeLists.txt")
    message(FATAL_ERROR "JUCE not found at ${JUCE_PATH}. Clone JUCE 9.0.0 into third_party/JUCE.")
endif()

add_subdirectory("${JUCE_PATH}" "${CMAKE_BINARY_DIR}/JUCE" EXCLUDE_FROM_ALL)

juce_add_console_app(reidom-engine
    PRODUCT_NAME "Reidom Engine"
    COMPANY_NAME "Reidom"
)

juce_add_binary_data(ReidomStarter HEADER_NAME ReidomStarter.h NAMESPACE ReidomStarter
    SOURCES assets/starter/starter.sf2 assets/starter/orchestra.sf2 assets/starter/band.sf2
            ../contracts/sound-packs.json ../contracts/orchestra-instruments.json ../contracts/band-instruments.json)
target_sources(reidom-engine PRIVATE
    src/main.cpp
    src/core/EngineTypes.h
    src/core/ReidomEngine.cpp
    src/core/ReidomEngine.h
    src/core/ProjectCommands.cpp
    src/core/NoteTransform.cpp
    src/core/ArrangementReview.cpp
    src/core/ReviewHarmony.cpp
    src/core/TrackMixCommands.cpp
    src/core/Vst3Commands.cpp
    src/core/NoteTiming.cpp
    src/core/ClipClipboard.cpp
    src/core/ClipMovement.cpp
    src/core/DocumentEditing.cpp
    src/core/SongStructure.cpp
    src/core/ProjectTiming.cpp
    src/core/SectionReplication.cpp
    src/core/SongStructure.h
    src/core/MidiIO.cpp
    src/audio/PracticeBus.cpp
    src/audio/AudioFeedback.cpp
    src/audio/AudioReview.cpp
    src/audio/MidiPlayback.cpp
    src/audio/NotePerformance.cpp
    src/audio/MidiRecording.cpp
    src/audio/TrackGainFades.cpp
    src/audio/TrackGainPoints.cpp
    src/audio/SamplerSound.cpp
    src/audio/LocalSources.cpp
    src/audio/BankView.cpp
    src/audio/BankReadAhead.cpp
    src/audio/SampleImport.cpp
    src/audio/SampleMapping.cpp
    src/audio/LegacyMapping.cpp
    src/audio/SoundFont.cpp
    src/audio/Vst3Worker.cpp
    src/audio/Vst3Live.cpp
    src/audio/Vst3LiveWorker.cpp
    src/audio/Vst3Process.cpp
    src/audio/OfflineRenderer.cpp
    src/audio/OfflineRenderer.h
    src/audio/NoteSchedule.h
    src/core/ProjectIO.cpp
    src/core/ProjectLibrary.cpp
    src/protocol/JsonUtils.cpp
    src/protocol/JsonUtils.h
    src/server/EngineServer.cpp
    src/server/EngineServer.h
    src/audio/DeviceSettings.cpp
    src/audio/DeviceSettings.h
    src/audio/RealtimeAudio.cpp
    src/audio/TrackEffects.cpp
    src/audio/TrackEffects.h
)
target_compile_definitions(reidom-engine PRIVATE
    JUCE_APPLICATION_NAME_STRING="$<TARGET_PROPERTY:reidom-engine,JUCE_PRODUCT_NAME>"
    JUCE_APPLICATION_VERSION_STRING="${PROJECT_VERSION}"
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    $<$<PLATFORM_ID:Windows>:JUCE_USE_WINRT_MIDI=1>
    JUCE_PLUGINHOST_VST3=1
)

if(MSVC)
    target_compile_options(reidom-engine PRIVATE /utf-8)
endif()

target_link_libraries(reidom-engine PRIVATE
    ReidomStarter
    juce::juce_audio_basics
    juce::juce_audio_devices
    juce::juce_audio_formats
    juce::juce_audio_processors
    juce::juce_core
    juce::juce_cryptography
    juce::juce_data_structures
    juce::juce_dsp
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)

if(WIN32)
    target_link_libraries(reidom-engine PRIVATE bcrypt)
endif()

install(TARGETS reidom-engine RUNTIME DESTINATION bin)

option(REIDOM_TEST_VST3 "Build test-only VST3 plug-ins" OFF)
if(REIDOM_TEST_VST3)
    juce_add_plugin(reidom-vst3-fixture COMPANY_NAME "Reidom Test" PRODUCT_NAME "Reidom Gain Fixture"
        BUNDLE_ID "ai.reidom.test.vst3-gain"
        PLUGIN_MANUFACTURER_CODE Rdmt PLUGIN_CODE Rgnt FORMATS VST3
        COPY_PLUGIN_AFTER_BUILD FALSE VST3_AUTO_MANIFEST FALSE)
    target_sources(reidom-vst3-fixture PRIVATE tests/Vst3GainFixture.cpp)
    target_link_libraries(reidom-vst3-fixture PRIVATE juce::juce_audio_processors juce::juce_recommended_config_flags)
    target_compile_definitions(reidom-vst3-fixture PRIVATE JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_VST3_CAN_REPLACE_VST2=0)
    juce_add_plugin(reidom-vst3-midi-fixture COMPANY_NAME "Reidom Test" PRODUCT_NAME "Reidom MIDI Fixture"
        BUNDLE_ID "ai.reidom.test.vst3-midi" PLUGIN_MANUFACTURER_CODE Rdmt PLUGIN_CODE RdMi
        FORMATS VST3 IS_SYNTH TRUE NEEDS_MIDI_INPUT TRUE COPY_PLUGIN_AFTER_BUILD FALSE VST3_AUTO_MANIFEST FALSE)
    target_sources(reidom-vst3-midi-fixture PRIVATE tests/Vst3InstrumentFixture.cpp)
    target_link_libraries(reidom-vst3-midi-fixture PRIVATE juce::juce_audio_processors juce::juce_recommended_config_flags)
    target_compile_definitions(reidom-vst3-midi-fixture PRIVATE JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_VST3_CAN_REPLACE_VST2=0)
endif()
