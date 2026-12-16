using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using UnityEngine;

namespace Aether.Graphics
{
    /// <summary>
    /// Captures Unity FrameTimingManager measurements using the Aether CSV column contract.
    /// GPU values are omitted when Unity does not provide a valid GPU timing sample.
    /// </summary>
    [DisallowMultipleComponent]
    public sealed class AetherGraphicsBenchmarkRunner : MonoBehaviour
    {
        private const int TimingBufferSize = 8;

        [Header("Benchmark")]
        [SerializeField] private string engineLabel = "AETHER HDRP";
        [SerializeField] private string qualityProfile = "High";
        [SerializeField, Range(0, 10000)] private int warmupFrames = 120;
        [SerializeField, Range(30, 10000)] private int sampleFrames = 600;
        [SerializeField] private bool startOnPlay;

        private readonly FrameTiming[] timingBuffer = new FrameTiming[TimingBufferSize];
        private readonly List<double> cpuSamples = new List<double>(600);
        private readonly List<double> gpuSamples = new List<double>(600);
        private bool running;
        private bool hasTimestamp;
        private ulong lastFrameStartTimestamp;
        private int observedFrames;

        public bool IsRunning => running;
        public int RecordedFrames => cpuSamples.Count;
        public int TargetSampleFrames => sampleFrames;

        private void Start()
        {
            if (startOnPlay) StartBenchmark();
        }

        private void Update()
        {
            if (!running) return;

            FrameTimingManager.CaptureFrameTimings();
            uint returned = FrameTimingManager.GetLatestTimings(
                (uint)timingBuffer.Length,
                timingBuffer
            );
            int timingCount = Math.Min((int)returned, timingBuffer.Length);
            SortTimingsByTimestamp(timingCount);

            // Process timing records chronologically rather than relying on the
            // undocumented ordering of the native timing buffer.
            for (int index = 0; index < timingCount; index++)
            {
                FrameTiming timing = timingBuffer[index];
                if (timing.frameStartTimestamp == 0UL) continue;
                if (hasTimestamp && timing.frameStartTimestamp <= lastFrameStartTimestamp) continue;

                hasTimestamp = true;
                lastFrameStartTimestamp = timing.frameStartTimestamp;
                observedFrames++;

                if (observedFrames <= warmupFrames) continue;
                if (cpuSamples.Count >= sampleFrames) break;

                if (IsPositiveFinite(timing.cpuFrameTime))
                {
                    cpuSamples.Add(timing.cpuFrameTime);
                    if (IsPositiveFinite(timing.gpuFrameTime))
                    {
                        gpuSamples.Add(timing.gpuFrameTime);
                    }
                }

                if (cpuSamples.Count >= sampleFrames)
                {
                    CompleteBenchmark();
                    break;
                }
            }
        }

        [ContextMenu("Start Benchmark")]
        public void StartBenchmark()
        {
            if (running) return;

            if (!FrameTimingManager.IsFeatureEnabled())
            {
                Debug.LogError(
                    "Frame Timing Stats are disabled or unsupported. Enable Player Settings > Frame Timing Stats " +
                    "and use a platform that supports Dynamic Resolution before benchmarking.",
                    this
                );
                return;
            }

            cpuSamples.Clear();
            gpuSamples.Clear();
            observedFrames = 0;
            hasTimestamp = false;
            lastFrameStartTimestamp = 0UL;

            // Establish a timestamp boundary so cached timing records from before
            // the benchmark are never counted as warmup or measured frames.
            FrameTimingManager.CaptureFrameTimings();
            uint existing = FrameTimingManager.GetLatestTimings(
                (uint)timingBuffer.Length,
                timingBuffer
            );
            for (int i = 0; i < existing; i++)
            {
                if (timingBuffer[i].frameStartTimestamp > lastFrameStartTimestamp)
                    lastFrameStartTimestamp = timingBuffer[i].frameStartTimestamp;
            }
            hasTimestamp = lastFrameStartTimestamp > 0UL;

            running = true;
            Debug.Log(
                $"AETHER benchmark started: {warmupFrames} warmup frames, {sampleFrames} measured frames.",
                this
            );
        }

        [ContextMenu("Cancel Benchmark")]
        public void CancelBenchmark()
        {
            if (!running) return;
            running = false;
            Debug.LogWarning(
                $"AETHER benchmark cancelled after {cpuSamples.Count} of {sampleFrames} CPU samples.",
                this
            );
        }

        private void SortTimingsByTimestamp(int count)
        {
            for (int i = 1; i < count; i++)
            {
                FrameTiming current = timingBuffer[i];
                int j = i - 1;
                while (j >= 0 && timingBuffer[j].frameStartTimestamp > current.frameStartTimestamp)
                {
                    timingBuffer[j + 1] = timingBuffer[j];
                    j--;
                }
                timingBuffer[j + 1] = current;
            }
        }

        private void CompleteBenchmark()
        {
            running = false;

            string directory = Path.Combine(Application.persistentDataPath, "AetherBenchmarks");
            Directory.CreateDirectory(directory);

            string timestamp = DateTime.UtcNow.ToString("yyyyMMdd_HHmmss", CultureInfo.InvariantCulture);
            string filePath = Path.Combine(directory, $"Aether_HDRP_{timestamp}.csv");
            File.WriteAllText(filePath, BuildCsv(), new UTF8Encoding(false));

            MetricSummary cpu = Summarize(cpuSamples);
            MetricSummary gpu = Summarize(gpuSamples);
            Debug.Log(
                $"AETHER benchmark complete. CPU average: {cpu.average:F3} ms, " +
                $"GPU samples: {gpuSamples.Count}/{cpuSamples.Count}. CSV: {filePath}",
                this
            );

            if (gpu == null)
            {
                Debug.LogWarning(
                    "Unity did not provide valid GPU frame-time samples. GPU columns were left blank; " +
                    "no CPU-to-GPU estimate was made.",
                    this
                );
            }
        }

        private string BuildCsv()
        {
            MetricSummary cpu = Summarize(cpuSamples);
            MetricSummary gpu = Summarize(gpuSamples);
            bool gpuTimingAvailable = gpuSamples.Count > 0 && gpu != null;
            string resolution = $"{Screen.width}x{Screen.height}";

            string[] columns =
            {
                "engine", "scene", "qualityProfile", "resolution", "gpuTimerAvailable", "gpuSampleCount",
                "sampleFrames", "cpuAvgMs", "cpuP50Ms", "cpuP95Ms", "cpuP99Ms",
                "gpuAvgMs", "gpuP50Ms", "gpuP95Ms", "averageFps",
                "drawCalls", "triangles", "geometries", "textures", "visibleObjects"
            };

            string[] values =
            {
                engineLabel,
                "Aether Graphics Benchmark - PBR GI Interior",
                qualityProfile,
                resolution,
                gpuTimingAvailable.ToString(),
                gpuSamples.Count.ToString(CultureInfo.InvariantCulture),
                cpuSamples.Count.ToString(CultureInfo.InvariantCulture),
                Format(cpu.average),
                Format(cpu.p50),
                Format(cpu.p95),
                Format(cpu.p99),
                gpuTimingAvailable ? Format(gpu.average) : "",
                gpuTimingAvailable ? Format(gpu.p50) : "",
                gpuTimingAvailable ? Format(gpu.p95) : "",
                Format(cpu.average > 0d ? 1000d / cpu.average : 0d),
                "", "", "", "", ""
            };

            var builder = new StringBuilder(1024);
            builder.AppendLine(JoinCsv(columns));
            builder.AppendLine(JoinCsv(values));
            return builder.ToString();
        }

        private static string JoinCsv(IReadOnlyList<string> values)
        {
            var builder = new StringBuilder();
            for (int i = 0; i < values.Count; i++)
            {
                if (i > 0) builder.Append(',');
                builder.Append('"');
                builder.Append((values[i] ?? string.Empty).Replace("\"", "\"\""));
                builder.Append('"');
            }
            return builder.ToString();
        }

        private static string Format(double value)
        {
            return value.ToString("F4", CultureInfo.InvariantCulture);
        }

        private static bool IsPositiveFinite(double value)
        {
            return value > 0d && !double.IsNaN(value) && !double.IsInfinity(value);
        }

        private static MetricSummary Summarize(List<double> source)
        {
            if (source == null || source.Count == 0) return null;

            double[] sorted = source.ToArray();
            Array.Sort(sorted);

            double total = 0d;
            for (int i = 0; i < sorted.Length; i++) total += sorted[i];

            return new MetricSummary
            {
                average = total / sorted.Length,
                p50 = Percentile(sorted, 0.50d),
                p95 = Percentile(sorted, 0.95d),
                p99 = Percentile(sorted, 0.99d)
            };
        }

        private static double Percentile(double[] sorted, double percentile)
        {
            int index = Mathf.Clamp(
                (int)Math.Ceiling(percentile * sorted.Length) - 1,
                0,
                sorted.Length - 1
            );
            return sorted[index];
        }

        private sealed class MetricSummary
        {
            public double average;
            public double p50;
            public double p95;
            public double p99;
        }
    }
}
