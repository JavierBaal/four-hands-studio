// Kept apart from JUCE (like CrashDump) so <windows.h> does not meet its headers.
#pragma once

namespace fh
{
/**
 * Windows gives audio threads their place through MMCSS ("Pro Audio"), as it gives the device's own
 * thread: without it a worker can wait behind ordinary work while a block is due (P3, AudioWorkers.h).
 * Elsewhere, nothing.
 */
void joinProAudio();
} // namespace fh
