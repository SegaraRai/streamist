# The host has these methods by name.
-keep class app.streamist.playback.MediaFiles { native <methods>; }
-keep class app.streamist.playback.PlaybackHost {
    native <methods>;
    public static void run(...);
}
