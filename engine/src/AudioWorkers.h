#pragma once

// P3 (14/12/2026, docs/audio-engine.md, 12): the engine's tracks on several cores. Until then every
// track, its instrument and its effects ran one after the other in the device's thread, in one core,
// and a song with heavy mastering plugins used 96 % of each 10 ms block there and cut out
// (ESTUDIO_MOTOR_TIEMPO_REAL.md, C2). Studio One, Reaper, Ardour and Tracktion share the tracks
// between the cores; so does this.
//
// A batch of jobs (one per track) is shared by the calling thread and the workers: each takes the
// next job until there are none, and the caller waits for the last one. No locks and no memory taken
// on the way: the workers spin for a moment after a batch (the next comes within the same block) and
// then sleep on their event until the next block.

#include <juce_core/juce_core.h>

#include <atomic>
#include <memory>
#include <vector>

class AudioWorkers
{
public:
    /** At most this many workers (the caller is one more thread). */
    static constexpr int kMaxWorkers = 15;

    AudioWorkers();
    ~AudioWorkers();

    /** Starts `workers` threads (0: everything runs in the caller). Never while a batch runs. */
    void start (int workers);
    void stop();
    int workers() const { return (int) threads.size(); }

    /** A job: `index` of the batch, on the thread numbered `worker` (0 is the caller). */
    using Job = void (*) (void* context, int index, int worker);

    /** Runs job(context, i, worker) for every i in [0, count) and returns when all have finished. */
    void run (int count, Job job, void* context);

    /** How many cores the audio may use by default: all the physical ones but one (Fran, 12/12/2026). */
    static int defaultWorkers();

private:
    class Worker;
    void work (int worker);

    std::vector<std::unique_ptr<Worker>> threads;
    std::atomic<Job> job { nullptr };
    std::atomic<void*> context { nullptr };
    /** Far past any batch between batches: a worker late from the last one never takes a job twice. */
    static constexpr int kIdle = 1 << 30;
    std::atomic<int> count { 0 }, next { kIdle }, remaining { 0 };
    std::atomic<juce::uint32> batch { 0 };
};
