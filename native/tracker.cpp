// Hand tracking as a small program of its own. It reads camera frames on stdin
// and answers each with one line of JSON on stdout.
//   in:  int32 width, int32 height (both even), then the frame as I420
//   out: {"hands":[[x0,y0,...,x20,y20],...],"palm":ms,"hand":ms,"cpu":"..."}   (x, y in 0..1)
// The steps follow MediaPipe's hand landmarker: find palms, then place 21 points
// on each hand, then follow each hand from where its points were last time.
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <string>
#include <vector>
#include "net.h"
#include "cpu.h"

struct Rect { float x, y, size, angle; };            // centre, side and turn, in pixels
struct Palm { float score, x0, y0, x1, y1, k[14]; }; // in widths of the input
struct Image { int w, h; std::vector<uint8_t> px; };

static const float PI = 3.14159265f;
static const float FOUND = 0.3f, PRESENT = 0.3f;
static double now() { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count(); }
static float sigmoid(float v) { return 1 / (1 + std::exp(-std::min(100.f, std::max(-100.f, v)))); }
static float wrap(float a) { return a - 2 * PI * std::floor((a + PI) / (2 * PI)); }

// Cuts a turned box out of the picture: r.size wide, scaled to `size` pixels wide
// and `tall` high, values 0..1. Black outside.
static ncnn::Mat crop(const Image& im, const Rect& r, int size, int tall) {
    ncnn::Mat out(size, tall, 3);
    const float s = r.size / size, c = std::cos(r.angle) * s, n = std::sin(r.angle) * s;
    float* R = out.channel(0); float* G = out.channel(1); float* B = out.channel(2);
    for (int y = 0; y < tall; y++) {
        const float v = y + 0.5f - tall / 2.f;
        float sx = r.x + (0.5f - size / 2.f) * c - v * n - 0.5f, sy = r.y + (0.5f - size / 2.f) * n + v * c - 0.5f;
        for (int x = 0; x < size; x++, sx += c, sy += n) {
            const int x0 = (int)std::floor(sx), y0 = (int)std::floor(sy), i = y * size + x;
            if (x0 < 0 || y0 < 0 || x0 + 1 >= im.w || y0 + 1 >= im.h) { R[i] = G[i] = B[i] = 0; continue; }
            const float fx = sx - x0, fy = sy - y0;
            const float a = (1 - fx) * (1 - fy) / 255, b = fx * (1 - fy) / 255, d = (1 - fx) * fy / 255, e = fx * fy / 255;
            const uint8_t* p = &im.px[(y0 * im.w + x0) * 3]; const uint8_t* q = p + im.w * 3;
            R[i] = p[0] * a + p[3] * b + q[0] * d + q[3] * e;
            G[i] = p[1] * a + p[4] * b + q[1] * d + q[4] * e;
            B[i] = p[2] * a + p[5] * b + q[2] * d + q[5] * e;
        }
    }
    return out;
}

static float overlap(const Palm& a, const Palm& b) {
    const float w = std::min(a.x1, b.x1) - std::max(a.x0, b.x0), h = std::min(a.y1, b.y1) - std::max(a.y0, b.y0);
    if (w <= 0 || h <= 0) return 0;
    return w * h / ((a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - w * h);
}

static void readPalms(const ncnn::Mat& scores, const ncnn::Mat& boxes, std::vector<Palm>& out) {
    const float n = scores.w; // both axes count in widths of the input
    for (int a = 0; a < scores.c; a++) for (int y = 0; y < scores.h; y++) for (int x = 0; x < scores.w; x++) {
        const float score = sigmoid(scores.channel(a).row(y)[x]);
        if (score < FOUND) continue;
        const float cx = (x + 0.5f) / n, cy = (y + 0.5f) / n;
        const auto v = [&](int j) { return boxes.channel(a * 18 + j).row(y)[x] / 192; };
        Palm p; p.score = score;
        p.x0 = cx + v(0) - v(2) / 2; p.x1 = p.x0 + v(2); p.y0 = cy + v(1) - v(3) / 2; p.y1 = p.y0 + v(3);
        for (int j = 0; j < 14; j++) p.k[j] = v(4 + j) + (j % 2 ? cy : cx);
        out.push_back(p);
    }
}

static std::vector<Rect> findPalms(const ncnn::Net& net, const Image& im) {
    // The model was made for 192x192 with black bars. It works on any multiple of
    // 16, so a wide picture skips most of the bars and nearly half the work.
    const float side = std::max(im.w, im.h);
    const int tall = im.w >= im.h ? std::min(192, (int)std::ceil(192.f * im.h / im.w / 16) * 16) : 192;
    const float left = (im.w - side) / 2, top = (im.h - side * tall / 192) / 2;
    ncnn::Extractor ex = net.create_extractor();
    ex.input("0", crop(im, {im.w / 2.f, im.h / 2.f, side, 0}, 192, tall));
    ncnn::Mat s1, b1, s2, b2;
    ex.extract("234", s1); ex.extract("237", b1); ex.extract("218", s2); ex.extract("220", b2);
    std::vector<Palm> all;
    readPalms(s1, b1, all); readPalms(s2, b2, all);
    std::sort(all.begin(), all.end(), [](const Palm& a, const Palm& b) { return a.score > b.score; });

    std::vector<Rect> out;
    while (!all.empty() && out.size() < 4) { // average each cluster of boxes, weighted by score
        const Palm best = all[0]; Palm sum = {}; std::vector<Palm> rest;
        for (const Palm& p : all) {
            if (overlap(best, p) < 0.3f && &p != &all[0]) { rest.push_back(p); continue; }
            sum.score += p.score;
            for (int j = 0; j < 18; j++) (&sum.x0)[j] += (&p.x0)[j] * p.score;
        }
        for (int j = 0; j < 18; j++) (&sum.x0)[j] /= sum.score;
        all.swap(rest);
        // The hand points from the wrist (0) to the root of the middle finger (2).
        const float angle = wrap(PI / 2 - std::atan2(sum.k[1] - sum.k[5], sum.k[4] - sum.k[0]));
        const float w = (sum.x1 - sum.x0) * side, h = (sum.y1 - sum.y0) * side;
        const float x = left + (sum.x0 + sum.x1) / 2 * side, y = top + (sum.y0 + sum.y1) / 2 * side;
        out.push_back({x + 0.5f * h * std::sin(angle), y - 0.5f * h * std::cos(angle), 2.6f * std::max(w, h), angle});
    }
    return out;
}

struct Hand { Rect rect; float p[42]; }; // points in pixels

static bool readHand(const ncnn::Net& net, const Image& im, const Rect& r, Hand& hand) {
    ncnn::Extractor ex = net.create_extractor();
    ex.input("0", crop(im, r, 224, 224));
    ncnn::Mat present, points;
    ex.extract("166", present);
    if (present[0] < PRESENT) return false;
    ex.extract("167", points);
    const float c = std::cos(r.angle), s = std::sin(r.angle);
    for (int i = 0; i < 21; i++) {
        const float x = (points[i * 3] / 224 - 0.5f) * r.size, y = (points[i * 3 + 1] / 224 - 0.5f) * r.size;
        hand.p[i * 2] = r.x + x * c - y * s;
        hand.p[i * 2 + 1] = r.y + x * s + y * c;
    }
    // Where to look next time: a box around the palm and lower finger joints.
    const float* p = hand.p;
    const float mx = ((p[10] + p[26]) / 2 + p[18]) / 2, my = ((p[11] + p[27]) / 2 + p[19]) / 2;
    const float angle = wrap(PI / 2 - std::atan2(p[1] - my, mx - p[0])), nc = std::cos(angle), ns = std::sin(angle);
    float x0 = 1e9f, y0 = 1e9f, x1 = -1e9f, y1 = -1e9f;
    for (int i : {0, 1, 2, 3, 5, 6, 9, 10, 13, 14, 17, 18}) {
        const float x = p[i * 2] * nc + p[i * 2 + 1] * ns, y = -p[i * 2] * ns + p[i * 2 + 1] * nc;
        x0 = std::min(x0, x); x1 = std::max(x1, x); y0 = std::min(y0, y); y1 = std::max(y1, y);
    }
    const float h = y1 - y0, x = (x0 + x1) / 2, y = (y0 + y1) / 2 - 0.1f * h;
    hand.rect = {x * nc - y * ns, x * ns + y * nc, 2 * std::max(x1 - x0, h), angle};
    return hand.rect.size > 8;
}

static bool same(const Rect& a, const Rect& b) { return std::hypot(a.x - b.x, a.y - b.y) < 0.3f * std::max(a.size, b.size); }

static void readFrame(const std::vector<uint8_t>& yuv, Image& im) {
    const int w = im.w, h = im.h, cw = w / 2;
    const uint8_t* U = &yuv[w * h]; const uint8_t* V = U + cw * (h / 2);
    im.px.resize((size_t)w * h * 3);
    const auto clip = [](int v) { return (uint8_t)std::min(255, std::max(0, v)); };
    // Lift dark pictures: hands in a dim room are found more often that way.
    long sum = 0; int count = 0;
    for (int i = 0; i < w * h; i += 7, count++) sum += yuv[i];
    const float mean = std::max(1.f, (float)sum / count - 16);
    const int gain = (int)(298 * std::min(1.8f, std::max(1.f, 95 / mean)));
    for (int y = 0; y < h; y++) {
        const uint8_t* Y = &yuv[y * w]; const uint8_t* u = U + (y / 2) * cw; const uint8_t* v = V + (y / 2) * cw;
        uint8_t* o = &im.px[y * w * 3];
        for (int x = 0; x < w; x++, o += 3) {
            const int l = gain * (Y[x] - 16) + 128, d = u[x / 2] - 128, e = v[x / 2] - 128;
            o[0] = clip((l + 409 * e) >> 8); o[1] = clip((l - 100 * d - 208 * e) >> 8); o[2] = clip((l + 516 * d) >> 8);
        }
    }
}

// Which cores, and how many, is fastest depends on the phone and on what else it is
// doing (drawing, sound, a screen recorder), so it is measured on the first frames.
struct Setup { int threads, cores; }; // cores: 0 all, 2 the big ones
struct Nets {
    ncnn::Net palm, hand;
    bool load(const std::string& dir, Setup s) {
        ncnn::set_cpu_powersave(s.cores);
        ncnn::set_omp_num_threads(s.threads);
        for (auto* n : {&palm, &hand}) { n->opt.num_threads = s.threads; n->opt.use_vulkan_compute = false; }
        return !palm.load_param((dir + "/palm.param").c_str()) && !palm.load_model((dir + "/palm.bin").c_str())
            && !hand.load_param((dir + "/hand.param").c_str()) && !hand.load_model((dir + "/hand.bin").c_str());
    }
};

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    if (!freopen("/dev/null", "w", stderr)) return 5; // nobody reads it, and a full pipe would block
    const std::string dir = argv[1];
    const int all = ncnn::get_cpu_count(), big = std::max(1, ncnn::get_big_cpu_count());
    std::vector<Setup> setups;
    if (argc > 2) setups = {{std::max(1, atoi(argv[2])), 0}};
    else {
        const auto option = [&](int threads, int cores) {
            if (threads > (cores ? big : all)) return;
            for (const Setup& s : setups) if (s.threads == threads && (s.cores == cores || big == all)) return;
            setups.push_back({threads, cores});
        };
        option(2, 2); option(4, 0); option(2, 0); option(1, 2); option(4, 2); option(1, 0);
    }
    Setup setup = setups[0];
    std::unique_ptr<Nets> nets(new Nets);
    if (!nets->load(dir, setup)) return 3;
    printf("{\"ready\":true}\n");
    fflush(stdout);

    const int TRIES = 4;
    size_t trying = 0; int tries = 0; double quickest = 1e9, trial[TRIES]; Setup best = setup;
    std::vector<Hand> hands;
    double lastSearch = 0;
    int32_t size[2];
    Image im; std::vector<uint8_t> yuv;
    while (fread(size, 4, 2, stdin) == 2) {
        if (size[0] < 16 || size[1] < 16 || size[0] > 4096 || size[1] > 4096 || size[0] % 2 || size[1] % 2) return 4;
        im.w = size[0]; im.h = size[1]; yuv.resize((size_t)im.w * im.h * 3 / 2);
        if (fread(yuv.data(), 1, yuv.size(), stdin) != yuv.size()) break;
        readFrame(yuv, im);

        const double t0 = now();
        const bool tuning = trying < setups.size() && setups.size() > 1;
        std::vector<Hand> found;
        const auto add = [&](const Rect& r) {
            Hand h;
            if (found.size() >= 2 || !readHand(nets->hand, im, r, h)) return;
            // A hand that has moved a lot was partly outside the box: look again, centred on it.
            if (std::hypot(h.rect.x - r.x, h.rect.y - r.y) > 0.17f * r.size) {
                Hand again;
                if (readHand(nets->hand, im, h.rect, again)) h = again;
            }
            for (const Hand& o : found) if (same(o.rect, h.rect)) return;
            found.push_back(h);
        };
        for (const Hand& h : hands) add(h.rect);
        const double t1 = now();
        double palmMs = 0;
        // Look for hands at once when one is missing; with one in view, now and
        // then for the second, which keeps the first one quick.
        if (tuning || found.empty() || found.size() < hands.size() || (found.size() < 2 && t1 - lastSearch > 700)) {
            const std::vector<Rect> palms = findPalms(nets->palm, im);
            lastSearch = now();
            palmMs = lastSearch - t1;
            for (const Rect& r : palms) {
                bool known = false;
                for (const Hand& h : found) known |= same(h.rect, r);
                if (!known) add(r);
            }
        }
        const double total = now() - t0;
        hands.swap(found);
        printf("{\"hands\":[");
        for (size_t i = 0; i < hands.size(); i++) {
            printf(i ? ",[" : "[");
            for (int j = 0; j < 42; j++) printf(j ? ",%.5f" : "%.5f", hands[i].p[j] / (j % 2 ? im.h : im.w));
            printf("]");
        }
        printf("],\"palm\":%.1f,\"hand\":%.1f,\"cpu\":\"%d-bit%s %d+%d cores, %d %s%s\"}\n", palmMs, total - palmMs, (int)sizeof(void*) * 8,
            ncnn::cpu_support_arm_asimdhp() ? " fp16" : "", big, all - big, setup.threads, setup.cores ? "big" : "any", tuning ? " (tuning)" : "");
        fflush(stdout);

        if (tuning) {
            trial[tries++] = palmMs;
            if (tries < TRIES) continue;
            std::sort(trial, trial + TRIES); // the first run after loading is slow; the lower half is typical
            const double typical = (trial[0] + trial[1]) / 2;
            if (typical < quickest * 0.93) { quickest = typical; best = setup; }
            tries = 0;
            trying++;
            setup = trying < setups.size() ? setups[trying] : best;
            nets.reset(new Nets);
            if (!nets->load(dir, setup)) return 3;
        }
    }
    return 0;
}
