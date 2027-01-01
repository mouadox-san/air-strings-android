package io.github.airstrings;

import android.content.Context;
import android.content.pm.PackageManager;
import android.util.Base64;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.concurrent.ArrayBlockingQueue;

/** Runs the native hand tracker (native/tracker.cpp) as a child process and feeds it frames. */
class Tracker implements Runnable {
    private static final String TAG = "AirStrings";
    private static final String[] MODELS = {"palm.param", "palm.bin", "hand.param", "hand.bin"};

    private static class Frame {
        String pixels;
        int width, height;
    }

    private final MainActivity activity;
    private final ArrayBlockingQueue<Frame> frames = new ArrayBlockingQueue<Frame>(4);
    private Thread thread;
    private volatile Process process;
    private volatile boolean stopped;

    Tracker(MainActivity activity) {
        this.activity = activity;
    }

    synchronized void start() {
        if (thread != null) {
            stop();
            try {
                thread.join(1000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        stopped = false;
        frames.clear();
        thread = new Thread(this, "hand-tracker");
        thread.start();
    }

    void stop() {
        stopped = true;
        if (thread != null) thread.interrupt();
        if (process != null) process.destroy();
    }

    void track(String pixels, int width, int height) {
        Frame frame = new Frame();
        frame.pixels = pixels;
        frame.width = width;
        frame.height = height;
        frames.offer(frame); // the page sends one at a time
    }

    @Override
    public void run() {
        // The child process inherits this: ahead of background work, behind sound and drawing.
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_DISPLAY);
        try {
            File program = new File(activity.getApplicationInfo().nativeLibraryDir, "libtracker.so");
            Process p = new ProcessBuilder(program.getPath(), unpackModels().getPath()).start();
            process = p;
            OutputStream in = p.getOutputStream();
            BufferedReader out = new BufferedReader(new InputStreamReader(p.getInputStream(), "US-ASCII"));
            answer(out);
            while (!stopped) {
                Frame frame = frames.take();
                byte[] rgb = Base64.decode(frame.pixels, Base64.DEFAULT);
                if (rgb.length != frame.width * frame.height * 3 / 2) throw new IOException("Bad frame: " + rgb.length + " bytes");
                in.write(ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).putInt(frame.width).putInt(frame.height).array());
                in.write(rgb);
                in.flush();
                answer(out);
            }
        } catch (InterruptedException e) {
            // stop() was called
        } catch (Exception e) {
            if (!stopped) {
                Log.e(TAG, "Native tracker failed", e);
                activity.answer("null");
            }
        } finally {
            if (process != null) process.destroy();
        }
    }

    private void answer(BufferedReader out) throws IOException {
        String line = out.readLine();
        if (line == null) throw new IOException("The tracker exited");
        activity.answer(line);
    }

    /** The tracker needs its models as real files; assets are packed inside the APK. */
    private File unpackModels() throws IOException, PackageManager.NameNotFoundException {
        long installed = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).lastUpdateTime;
        File folder = activity.getDir("models", Context.MODE_PRIVATE), done = new File(folder, "done-" + installed);
        if (done.exists()) return folder;
        File[] old = folder.listFiles();
        if (old != null) for (File f : old) f.delete();
        byte[] buffer = new byte[65536];
        for (String name : MODELS) {
            try (InputStream from = activity.getAssets().open("models/" + name);
                 OutputStream to = new FileOutputStream(new File(folder, name))) {
                for (int n; (n = from.read(buffer)) > 0; ) to.write(buffer, 0, n);
            }
        }
        if (!done.createNewFile()) Log.w(TAG, "Could not mark the models as unpacked");
        return folder;
    }
}
