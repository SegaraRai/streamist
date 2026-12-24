---
"@streamist/web": patch
"@streamist/native": patch
---

In the apps, media keys and the system's media controls now steer whichever device is playing. Play and pause used to start this device's own track for a moment and never reached the other device. On Android, Previous goes back to the previous track, and Next works with gapless playback off. Other devices see a seek made with the system's controls at once, and the Windows taskbar button always shows whether music plays.
