// Four Hands Engine: tests of the tracks on several cores (ParallelTest.cpp).
#pragma once

namespace fh
{
/** P3's part of --selftest: 0, or the code of the first check that failed (90 to 92). */
int parallelSelfTest();
/** How long a block of `tracks` heavy tracks takes on 1, 2, 4, 8 and 16 threads. */
int parallelBench (int tracks, double burnMicroseconds);
/** P2's part of --selftest: 0, or the code of the first check that failed (93 to 95). */
int protectionSelfTest();
/** P4's part of --selftest: 0, or the code of the first check that failed (96 to 98). */
int latencySelfTest();
} // namespace fh
