const stories = [
  [
    "Design",
    "Type Journal",
    "The quiet craft of railway signage",
    "9:42 AM",
    "At a busy station, a letter has a fraction of a second to do its job. We follow a sign painter from the platform to the workshop.",
  ],
  [
    "Science",
    "Field Notes",
    "A pocket atlas of the night sky",
    "9:17 AM",
    "Start with one bright star. Return to the same spot after dinner each night and mark its position against the roofline.",
  ],
  [
    "Culture",
    "The Long Read",
    "Inside the last independent map shop",
    "8:56 AM",
    "Every drawer tells a story. In the bottom one, a paper street plan still shows the river before the bridges went up.",
  ],
  [
    "Design",
    "Form & Function",
    "What makes a good reading chair?",
    "8:30 AM",
    "A low seat, a steady arm and just enough room for a book. We spent a week in the library comparing notes.",
  ],
  [
    "Science",
    "Observatory",
    "Listening to the ocean floor",
    "7:54 AM",
    "Deep below the surface, long recordings reveal distant storms, passing ships and the soft clicks of marine life.",
  ],
  [
    "Culture",
    "Open Shelf",
    "A short history of the public library",
    "Yesterday",
    "The first lending desks were built for keeping ledgers. Over time, the furniture changed to make more room for readers.",
  ],
];
let view = "All items",
  open = -1,
  only = false;
const read = new Set([5]),
  stars = new Set([1]),
  $ = (s) => document.querySelector(s);
function render() {
  const rows = stories
    .map((s, i) => i)
    .filter(
      (i) =>
        view === "All items" ||
        view === stories[i][0] ||
        (view === "Starred" && stars.has(i)),
    );
  $(".tools strong").textContent = view;
  $("small").textContent = rows.filter((i) => !read.has(i)).length + " unread";
  $("b").textContent = stories.length - read.size;
  $("#unread").setAttribute("aria-pressed", only);
  for (const b of document.querySelectorAll("aside button")) {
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
      (i === open ? "<p>" + body + "</p>" : "");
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
}
render();
