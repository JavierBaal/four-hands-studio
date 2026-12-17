// Four Hands Engine: the tests of the audio tracks' player (ClipTest.cpp).
#pragma once
#include <juce_core/juce_core.h>

namespace fh
{
/** The clip player's part of --selftest: 0, or the code of the first check that failed (100 to 105). */
int clipSelfTest();

/**
 * The listening test (--play-clips <folder> [seconds] [from]): every audio file of the folder on its
 * own track, all at once from the song's start (or `from` seconds in, to hear a start mid-file),
 * through the whole engine and the sound card, with the protection and the cores on. Prints what
 * was read late from disk and how long the blocks took.
 */
int playClips (const juce::File& folder, double seconds, double from);
} // namespace fh
