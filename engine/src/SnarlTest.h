// Four Hands Engine: Snarl's tests, bench and demos (SnarlTest.cpp).
#pragma once

#include <juce_core/juce_core.h>

namespace fh
{
/** Snarl's part of --selftest: 0, or the code of the first check that failed (70 to 77). */
int snarlSelfTest();
/** The fraction of a core Snarl takes with `voices` keys held for `seconds` (offline). */
double snarlLoad (int voices, double seconds);
/** Renders the listening test's phrases into `folder` (WAV, 48 kHz, 24 bits) and sonidos.txt. */
int snarlDemo (const juce::File& folder);
} // namespace fh
