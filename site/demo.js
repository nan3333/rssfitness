const stories = [
  [
    "Design",
    "Type Journal",
    "The quiet craft of railway signage",
    "9:42 AM",
    `<p>At a busy station, a letter has a fraction of a second to do its job. Mara sets two versions of <strong>Platform 8</strong> against the wall, then walks me to the far end of the concourse.</p>
    <blockquote>“Now try reading it while you’re looking for your ticket.”</blockquote>
    <p>Halfway back, I see the difference. On the first sign the loops of the eight have filled in. On the second, a sliver of white still separates them. Back in the workshop, Mara widens each loop by the width of a pencil line.</p>`,
  ],
  [
    "Science",
    "Field Notes",
    "A pocket atlas of the night sky",
    "9:17 AM",
    `<p>My first star chart fits on the back of a grocery receipt. Along the bottom I drew the chimney, the television aerial and the crooked edge of the shed.</p>
    <strong>Make your own chart</strong>
    <ol><li>Find a spot with a clear view of the rooftops.</li><li>Sketch the skyline and mark one bright star. Write down the time.</li><li>Come back an hour later. Add a second dot in a different color.</li></ol>
    <p>Keep the paper by the door. Tomorrow night, see how much of the sky you can recognize before you look down.</p>`,
  ],
  [
    "Culture",
    "The Long Read",
    "Inside the last independent map shop",
    "8:56 AM",
    `<p>“Which year?” the shopkeeper asks when I tell her I’m looking for a map of home. I hadn’t thought to bring a date.</p>
    <p>We settle on <strong>the summer I learned to ride a bike</strong>. She slides a street plan out of the bottom drawer. There’s the ferry landing, the old flour mill and a blank patch where the supermarket stands today.</p>
    <blockquote>For the first time in thirty years I can follow the whole ride home.</blockquote>`,
  ],
  [
    "Design",
    "Form & Function",
    "What makes a good reading chair?",
    "8:30 AM",
    `<p>We spent a week moving the same heavy atlas from chair to chair in the library. The most popular seat was a plain wooden armchair by the returns desk.</p>
    <strong>What the readers liked</strong>
    <ul><li>Wide arms that supported both elbows.</li><li>A shallow seat that let their feet rest on the floor.</li><li>Just enough space to turn a page without lifting the book.</li></ul>
    <p>On Friday we moved the chair away from the window. By lunch someone had moved it back.</p>`,
  ],
  [
    "Science",
    "Observatory",
    "Listening to the ocean floor",
    "7:54 AM",
    `<p>At first the whole recording sounds like a refrigerator running in the next room. Then the ship passes and we can hear what was underneath.</p>
    <p><strong>02:14</strong> · A short run of clicks, followed by a long pause.<br><strong>02:19</strong> · A low rumble builds in the left channel.<br><strong>02:23</strong> · The clicks return, almost twice as fast.</p>
    <p>In the logbook beside the headphones, someone has penciled a question in the margin. <em>Are we hearing one animal or two?</em></p>`,
  ],
  [
    "Culture",
    "Open Shelf",
    "A short history of the public library",
    "Yesterday",
    `<p>In the oldest photograph of our branch, the lending desk stretches from wall to wall. A reader stands at a little window with a slip of paper. All the books are behind the counter.</p>
    <p><strong>Twenty years later</strong>, the same desk is half as long. A child in a striped sweater is sitting on the floor between the shelves, five books open around her.</p>
    <p>The caption reads simply, <em>New shelving, west wall.</em></p>`,
  ],
];
customElements.define(
  "sample-inbox",
  class extends HTMLElement {
    connectedCallback() {
      if (this.childElementCount) return;
      this.innerHTML = `<div class="panel">
          <aside>
            <button class="active" data-view="All items">
              All items <b>5</b></button
            ><button data-view="Starred">☆ &nbsp;Starred</button>
            <h4>Subscriptions</h4>
            <button data-view="Design">Design</button
            ><button data-view="Science">Science</button
            ><button data-view="Culture">Culture</button>
          </aside>
          <div class="inbox">
            <div class="tools">
              <strong>All items</strong><small>5 unread</small
              ><button id="unread" aria-pressed="false">Unread only</button
              ><button id="all">Mark all read</button>
            </div>
            <div id="items"></div>
          </div>
        </div>`;
      let view = "All items",
        open = -1,
        only = false;
      const read = new Set([5]),
        stars = new Set([1]),
        $ = (s) => this.querySelector(s);
      const render = () => {
        const rows = stories
          .map((s, i) => i)
          .filter(
            (i) =>
              view === "All items" ||
              view === stories[i][0] ||
              (view === "Starred" && stars.has(i)),
          );
        $(".tools strong").textContent = view;
        $("small").textContent =
          rows.filter((i) => !read.has(i)).length + " unread";
        $("b").textContent = stories.length - read.size;
        $("#unread").setAttribute("aria-pressed", only);
        for (const b of this.querySelectorAll("aside button")) {
          b.classList.toggle("active", b.dataset.view === view);
          b.onclick = () => {
            view = b.dataset.view;
            open = -1;
            render();
          };
        }
        $("#all").onclick = () => {
          rows.forEach((i) => read.add(i));
          open = -1;
          render();
        };
        $("#unread").onclick = () => {
          only = !only;
          open = -1;
          render();
        };
        $("#items").replaceChildren();
        for (const i of rows) {
          if (only && read.has(i) && i !== open) continue;
          const [, feed, title, time, body] = stories[i],
            a = document.createElement("article");
          if (read.has(i)) a.className = "read";
          a.innerHTML =
            '<button class="star" aria-label="Star ' +
            title +
            '" aria-pressed="' +
            stars.has(i) +
            '">' +
            (stars.has(i) ? "★" : "☆") +
            '</button><button class="story" aria-expanded="' +
            (i === open) +
            '"><span>' +
            feed +
            "</span><span>" +
            title +
            "</span><time>" +
            time +
            "</time></button>" +
            (i === open ? '<div class="sampleBody">' + body + "</div>" : "");
          a.firstChild.onclick = () => {
            stars.has(i) ? stars.delete(i) : stars.add(i);
            render();
          };
          a.children[1].onclick = () => {
            read.add(i);
            open = i === open ? -1 : i;
            render();
          };
          $("#items").append(a);
        }
        if (!$("#items").childElementCount)
          $("#items").innerHTML = "<p>No matching stories.</p>";
      };
      render();
    }
  },
);
