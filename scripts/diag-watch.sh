#!/usr/bin/env bash
# Runs the named journeys and records the machine's memory, processes and disk
# every 3 seconds, and ends the run while the machine can still report.
set -uo pipefail
mkdir -p diag-out
regex=()
for f in $FILES; do regex+=("/${f//./\\.}\$"); done
setsid scripts/on-screen.sh pnpm exec playwright test --no-deps --project=styles --project=renderer --project=application --reporter=list,json "${regex[@]}" > diag-out/journeys.log 2>&1 &
run=$!
started=$SECONDS
why=finished
while kill -0 "$run" 2>/dev/null; do
  free_mb=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
  {
    echo "== $((SECONDS - started))s free=${free_mb}MB procs=$(ls -d /proc/[0-9]* | wc -l) load=$(cut -d' ' -f1-3 /proc/loadavg) disk=$(df -m --output=avail . | tail -1 | tr -d ' ')MB fds=$(cut -f1 /proc/sys/fs/file-nr)"
    ps -eo pid,ppid,rss,pcpu,etimes,args --sort=-rss | head -7 | cut -c1-330
  } >> diag-out/watch.log
  if [ "$free_mb" -lt 1500 ] || [ $((SECONDS - started)) -gt 1200 ]; then
    [ "$free_mb" -lt 1500 ] && why="memory" || why="time"
    ps -eo pid,ppid,rss,pcpu,etimes,stat,wchan:24,args --sort=-rss > diag-out/processes.txt
    ps -ejHf > diag-out/tree.txt
    pkill -KILL -g "$run"
    pkill -KILL -f 'electron/dist' ; pkill -KILL -f playwright
    break
  fi
  sleep 3
done
wait "$run"; code=$?
echo "ended: $why, exit $code, after $((SECONDS - started))s" | tee -a diag-out/watch.log
tail -60 diag-out/journeys.log
echo "--- lowest memory"
grep '^==' diag-out/watch.log | sort -t= -k4 | awk -F'free=' '{split($2,a,"MB"); print a[1], $0}' | sort -n | head -3
[ "$why" = finished ] && [ "$code" = 0 ]
