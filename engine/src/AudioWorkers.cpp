#include "AudioWorkers.h"

#include <juce_audio_basics/juce_audio_basics.h>

#include <thread>

#if JUCE_WINDOWS
 #include <windows.h>
#endif

namespace
{
/** A pause that tells the core it is spinning (and lets the other hyperthread run). */
inline void relax()
{
#if defined(_M_X64) || defined(_M_IX86) || defined(__x86_64__) || defined(__i386__)
 #if defined(_MSC_VER)
    YieldProcessor();
 #else
    __builtin_ia32_pause();
 #endif
#else
    std::this_thread::yield();
#endif
}

#if JUCE_WINDOWS
/**
 * Windows gives audio threads their place through MMCSS ("Pro Audio"), as it gives the device's own
 * thread: without it a worker can wait behind ordinary work while a block is due.
 */
void joinProAudio()
{
    using Set = HANDLE (WINAPI*) (LPCWSTR, LPDWORD);
    static Set set = [] {
        auto* avrt = LoadLibraryW (L"avrt.dll");
        return avrt != nullptr ? (Set) GetProcAddress (avrt, "AvSetMmThreadCharacteristicsW") : nullptr;
    }();
    if (set != nullptr)
    {
        DWORD task = 0;
        set (L"Pro Audio", &task);
    }
}
#endif
} // namespace

class AudioWorkers::Worker : public juce::Thread
{
public:
    Worker (AudioWorkers& owner, int number) : juce::Thread ("Four Hands audio " + juce::String (number)), owner (owner), number (number) {}

    void run() override
    {
#if JUCE_WINDOWS
        joinProAudio();
#endif
        juce::ScopedNoDenormals noDenormals;
        juce::uint32 seen = owner.batch.load (std::memory_order_acquire);
        while (! threadShouldExit())
        {
            const auto now = owner.batch.load (std::memory_order_acquire);
            if (now != seen)
            {
                seen = now;
                owner.work (number);
                continue;
            }
            // The next batch usually comes within the same block: spin for a moment before sleeping.
            bool came = false;
            const auto until = juce::Time::getHighResolutionTicks() + juce::Time::secondsToHighResolutionTicks (0.0003);
            while (juce::Time::getHighResolutionTicks() < until)
            {
                if (owner.batch.load (std::memory_order_acquire) != seen)
                {
                    came = true;
                    break;
                }
                relax();
            }
            if (! came)
                wake.wait (5);
        }
    }

    juce::WaitableEvent wake;

private:
    AudioWorkers& owner;
    const int number;
};

AudioWorkers::AudioWorkers() = default;

AudioWorkers::~AudioWorkers()
{
    stop();
}

int AudioWorkers::defaultWorkers()
{
    // All the physical cores but one for the audio, the device's thread being one of them.
    const int cores = juce::jmax (1, juce::SystemStats::getNumPhysicalCpus());
    return juce::jlimit (0, kMaxWorkers, cores - 2);
}

void AudioWorkers::start (int workers)
{
    stop();
    workers = juce::jlimit (0, kMaxWorkers, workers);
    for (int i = 1; i <= workers; ++i)
    {
        auto w = std::make_unique<Worker> (*this, i);
        // Just below the device's thread, which is the one that must never wait.
        w->startRealtimeThread (juce::Thread::RealtimeOptions {}.withPriority (9));
        threads.push_back (std::move (w));
    }
}

void AudioWorkers::stop()
{
    for (auto& t : threads)
        t->signalThreadShouldExit();
    for (auto& t : threads)
    {
        t->wake.signal();
        t->stopThread (2000);
    }
    threads.clear();
}

void AudioWorkers::work (int worker)
{
    for (;;)
    {
        const int i = next.fetch_add (1, std::memory_order_acq_rel);
        if (i >= count.load (std::memory_order_acquire))
            return;
        job.load (std::memory_order_acquire) (context.load (std::memory_order_acquire), i, worker);
        remaining.fetch_sub (1, std::memory_order_acq_rel);
    }
}

void AudioWorkers::run (int n, Job j, void* c)
{
    if (n <= 0)
        return;
    if (threads.empty() || n == 1)
    {
        for (int i = 0; i < n; ++i)
            j (c, i, 0);
        return;
    }
    job.store (j, std::memory_order_release);
    context.store (c, std::memory_order_release);
    count.store (n, std::memory_order_release);
    remaining.store (n, std::memory_order_release);
    next.store (0, std::memory_order_release);
    batch.fetch_add (1, std::memory_order_acq_rel);
    for (auto& t : threads)
        t->wake.signal();
    work (0);
    // The last jobs may still be running on the workers.
    while (remaining.load (std::memory_order_acquire) > 0)
        relax();
    next.store (kIdle, std::memory_order_release);
}
