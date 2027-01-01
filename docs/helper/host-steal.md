# Processor time a host takes back

A virtual machine's host can run something else while the machine still has work.
Linux counts that time as steal, the eighth number of each processor's line in `/proc/stat`, when the host reports it.
Node's processor times leave steal out, so `readProcessorTimes` (`src/core/placed/processorTimes.ts`) reads the file itself on Linux.
Steal counts in the window's total and never as idle, so placement and the heavy-run line count less idle room while the host takes time back (outside issue #2103).

Node's own times stand where the file does not read or its lines hold no steal, and on macOS and Windows.
A window with steal at one end only is measured without it, since the counter runs from the system's start.

Not every host reports steal: a guest on Apple's Virtualization framework reads 0 while its Mac is short of processors, and its reading stays as Node has it.
