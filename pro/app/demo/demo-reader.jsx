"use client";

import { ReaderApp } from "../../../src/reader-app.jsx";
import { keyOf } from "../../../src/reader-model.js";

function entry(id, title, markup, flags = {}) {
  return {
    id,
    title,
    markup,
    date: Date.UTC(2026, 9, 18, 12) - id * 7200000,
    ...flags,
  };
}

const samples = [
  [
    "Outdoors",
    "Field Notes",
    [
      entry(
        3,
        "An atlas of the sky above the lake",
        `
      <figure><img src="/samples/blue-hour.svg" alt="A crescent moon and a trail of stars above snowy peaks and a pine-lined lake">
      <figcaption>Blue hour at Juniper Lake · From the October sketchbook</figcaption></figure>
      <p>My first star chart fit on the back of a grocery receipt. Along the bottom I drew the chimney, the television aerial and the crooked edge of the shed.</p>
      <p>Up here I have to start again. The <strong>two peaks across the water</strong> make good landmarks. I put a dot just above the saddle and wait for the next star to appear.</p>
      <blockquote>By the time I fill the page, I need a light to read it.</blockquote>
      <h3>Try it from your window</h3>
      <ol><li>Sketch the skyline. Leave plenty of room above it.</li><li>Mark one bright star and write down the time.</li><li>Come back an hour later. Add a second dot in a different color.</li></ol>
      <p><a href="/samples/blue-hour.svg">View the illustration at full size</a></p>`,
        { star: true },
      ),
      entry(
        8,
        "The path that disappears at high tide",
        `<p>We set out at six, while the last strip of sand still joined the island to the shore. Each step across the causeway squeezed a little water up around our boots.</p><p>From the lighthouse at noon we could see only the tips of the black posts, making a dotted line back to the village.</p>`,
        { read: true },
      ),
    ],
  ],
  [
    "Sound & motion",
    "Small Hours",
    [
      entry(
        1,
        "Audio · A music box for the last train",
        `
      <p>At the station, two chimes sound just before the doors close. I took that little interval home and built a tune around it.</p>
      <p><strong>Listen for</strong> the low notes answering the treble line halfway through. The last note hangs in the air like a bell.</p>
      <p><em>Original instrumental miniature · 16 seconds</em></p>
      <audio src="/samples/last-train.mp3"></audio>`,
        { star: true },
      ),
      entry(
        10,
        "A room with a long echo",
        `<p>In the empty swimming pool, even a dropped pencil gets an encore. We brought a snare drum down the tiled steps and set a microphone at the deep end.</p><p>On the recording, the first tap arrives sharp and dry. Its echo sounds almost like rain.</p>`,
      ),
    ],
  ],
  [
    "Sound & motion",
    "Motion Studies",
    [
      entry(
        2,
        "Video · Twelve pendulums, one wave",
        `
      <p>Release a row of pendulums together and watch the pattern come apart. Each one completes one more swing than its neighbor. At the end of the loop, <strong>all twelve line up again</strong>.</p>
      <p><em>Motion study · 12 seconds · Silent</em></p>
      <video><source src="/samples/wave.mp4"><source src="/samples/wave.webm"></video>`,
      ),
      entry(
        11,
        "Why the last frame is missing",
        `<p>I drew a circle at the top of a wheel and turned it a little for each frame. Every time the film looped, the wheel seemed to catch.</p><blockquote>Frame twenty-five was frame one all over again.</blockquote><p>Cutting the duplicate gave the wheel its smooth roll back.</p>`,
        { read: true },
      ),
    ],
  ],
  [
    "Design",
    "Type Journal",
    [
      entry(
        4,
        "The quiet craft of railway signage",
        `<p>At a busy station, a letter has a fraction of a second to do its job. Mara sets two versions of <strong>Platform 8</strong> against the wall, then walks me to the far end of the concourse.</p><blockquote>“Now try reading it while you’re looking for your ticket.”</blockquote><p>On the first sign the loops of the eight have filled in. On the second, a sliver of white still separates them. Back in the workshop, Mara widens each loop by the width of a pencil line.</p>`,
      ),
      entry(
        9,
        "Proofs from a pocket press",
        `<p>Our first proof read <del>Night Farry</del> <mark>Night Ferry</mark>. It took three readers to catch the stray letter in the title.</p><h3>In the type case</h3><ul><li>24 pt for the cover</li><li>10 pt for the timetable</li><li>A brass rule between departures</li></ul>`,
        { star: true, read: true },
      ),
    ],
  ],
  [
    "Design",
    "View Source",
    [
      entry(
        5,
        "A clock in three lines of code",
        `<p>For my studio clock, the hardest part was deciding what to leave out. I settled on <em>hours and minutes</em>. No blinking colon. No seconds ticking away in the corner.</p><pre><code>const time = new Intl.DateTimeFormat([], {
  hour: "numeric", minute: "2-digit"
});
time.format(new Date());</code></pre><p>The browser takes care of the local time format. Press <kbd>J</kbd> or <kbd>K</kbd> to move between stories in this reader.</p>`,
      ),
      entry(
        12,
        "The pleasure of a small feed",
        `<p>My favorite subscription has published four times in seven years. Every spring I wonder if it’s still alive. This morning a new item arrived with a single line.</p><blockquote>The pear tree has finally blossomed.</blockquote>`,
        { read: true },
      ),
    ],
  ],
  [
    "Outdoors",
    "Trail Kitchen",
    [
      entry(
        6,
        "Breakfast for two at the ridge shelter",
        `<p>One dented pot, two spoons and a view of the valley. Here’s the mix I pack the night before.</p><table><caption>Apple oats</caption><thead><tr><th>Ingredient</th><th>Solo</th><th>For two</th></tr></thead><tbody><tr><td>Rolled oats</td><td>½ cup</td><td>1 cup</td></tr><tr><td>Dried apple</td><td>2 tbsp</td><td>¼ cup</td></tr><tr><td>Water</td><td>1 cup</td><td>2 cups</td></tr></tbody></table><p>Simmer until the apples soften. Finish with cinnamon and a pinch of salt.</p>`,
      ),
      entry(
        7,
        "What earned a place in my day pack",
        `<dl><dt><strong>A screw-top tin</strong></dt><dd>For tea leaves on the way out and damp bags on the way home.</dd><dt><strong>A square of linen</strong></dt><dd>Wrap lunch, wipe the spoon, then tie it to the pack to dry.</dd></dl>`,
        { read: true },
      ),
    ],
  ],
];

// Only reading capabilities. Resolve attachment paths on this origin without
// inventing publisher links or connecting to an account, worker or cache.
const feedUrl = (index) => new URL("/demo/feed/" + index, location.origin).href;
const host = {
  cloud: true,
  readOnly: true,
  icon: "/icon.png",
  home: "/",
  get initialArticle() {
    return typeof window === "undefined"
      ? ""
      : keyOf({ url: feedUrl(0) }, samples[0][2][0]);
  },
  async list() {
    return samples.map(([folder, title, items], sidebarIndex) => ({
      folder,
      title,
      items,
      sidebarIndex,
      url: feedUrl(sidebarIndex),
      reading: "feed",
    }));
  },
  async content(feed, item) {
    return item;
  },
};

export default function DemoReader() {
  return (
    <ReaderApp
      host={host}
      account={
        <div className="demoLinks">
          <span>Read-only demo</span>
          <a href="/#install">Free extension</a>
          <a href="/pro">Explore Pro →</a>
        </div>
      }
    />
  );
}
