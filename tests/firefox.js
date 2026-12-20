import { firefoxVerdict } from "./native-firefox.js";
import fs from "node:fs";
import http from "node:http";
import assert from "node:assert/strict";
const server = http.createServer((req, res) => {
  if (req.url === "/story") {
    res.setHeader("Content-Type", "text/html");
    return res.end(
      "<article><p>" +
        "This is the complete Firefox text, with several sentences for testing. ".repeat(
          12,
        ) +
        "</p></article>",
    );
  }
  res.end(
    '<rss><channel><title>Fixture</title><item><title>Firefox test article</title><link>/story</link><description><![CDATA[<p><strong>Brief</strong></p><img src="/photo">]]></description></item>' +
      '<item><title>Podcast</title><link>/episode</link><description>Episode notes</description>' +
      '<enclosure type="audio/mpeg" url="/download/1?token=test&amp;part=1"/>' +
      '<enclosure type="video/mp4" url="/download/2"/></item>' +
      '<item><title>Member post</title><link>https://www.patreon.com/posts/test-123</link><description>Member text</description></item></channel></rss>',
  );
});
const d = "test-output/firefox";
fs.mkdirSync("test-output", { recursive: true });
fs.cpSync("firefox", d, { recursive: true });
const manifest = JSON.parse(fs.readFileSync(d + "/manifest.json"));
manifest.host_permissions = ["http://127.0.0.1/*"];
fs.writeFileSync(d + "/manifest.json", JSON.stringify(manifest));
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + server.address().port + "/feed";
  // Firefox isolates extension pages from Playwright. Report test results in the tab title.
  fs.appendFileSync(
    d + "/reader.js",
    `
 ;(async()=>{
 try{
 const wait=async selector=>{
 for(let i=0;i<80;i++){
 const node=document.querySelector(selector)
 if(node)return node
 await new Promise(r=>setTimeout(r,50))
 }
 throw Error("Missing "+selector+" "+document.body.innerText.slice(-180))
 }
 ;(await wait("#welcome[open] #privateMode")).click()
 await wait("#welcome:not([open])")
 await wait(".empty")
 const optional=browser.runtime.getManifest().browser_specific_settings.gecko.data_collection_permissions.optional
 const permissions=await browser.permissions.getAll()
 if(!optional?.length || !permissions.data_collection || optional.some(type=>permissions.data_collection.includes(type)))throw Error("Unexpected initial Pro consent")
 // Simulate a site grant without the data grant. No device request may leave Firefox.
 const originalRequest=browser.permissions.request
 const originalFetch=window.fetch
 let requested, sent=false
 browser.permissions.request=async options=>{requested=options;return true}
 window.fetch=async ()=>{sent=true;throw Error("Unexpected request")}
 await window.rssProConnect()
 browser.permissions.request=originalRequest
 window.fetch=originalFetch
 if(!requested?.origins?.length || !optional.every(type=>requested.data_collection.includes(type)) ||
   sent || !document.querySelector("#proStatus").textContent.includes("paused"))throw Error("Firefox Pro consent gate failed")
 const result=await browser.runtime.sendMessage({action:"add",url:"${url}",folder:"Test"})
 if(result.error)throw Error(result.error)
 document.querySelector("#refresh").click()
 const row=await wait(".row")
 if(!row.textContent.includes("Firefox test article"))throw Error("Wrong article")
 function choose(selector,value){
   const select=document.querySelector(selector)
   select.value=value
   select.dispatchEvent(new Event("change",{bubbles:true}))
 }
 choose("#defaultphotos","ask")
 choose("#defaultreading","ask")
 row.click()
 await wait(".storyText strong")
 await wait(".showImages")
 if(document.querySelector(".storyText img"))throw Error("Image should be blocked")
 choose("#defaultreading","auto")
 await wait(".storyStatus:not(:empty)")
 await wait(".storyText p")
 for(let i=0;i<60&&!document.querySelector(".storyText").textContent.includes("complete Firefox");i++)await new Promise(r=>setTimeout(r,50))
 if(!document.querySelector(".storyText").textContent.includes("complete Firefox"))throw Error(document.querySelector(".storyStatus").textContent)
 document.querySelector(".star").click()
 await wait(".star[aria-pressed=true]")
 document.querySelectorAll(".row")[1].click()
 const audio=await wait(".storyMedia audio[controls] source")
 const video=await wait(".storyMedia video[controls] source")
 if(!audio.src.endsWith("/download/1?token=test&part=1")||!video.src.endsWith("/download/2"))throw Error("Wrong media URL")
 if(!document.querySelector(".storyText").textContent.includes("Episode notes"))throw Error("Missing episode notes")
 document.querySelectorAll(".row")[2].click()
 for(let i=0;i<60&&!document.querySelector(".storyText")?.textContent.includes("Member text");i++)await new Promise(r=>setTimeout(r,50))
 if(!document.querySelector(".storyText").textContent.includes("Member text")||document.querySelector(".extract")||!document.querySelector(".storyStatus").textContent.includes("Showing the feed entry"))throw Error("Patreon feed fallback failed")
 document.title="PASS"
 }catch(e){document.title="FAIL "+e.message}
 })()
 `,
  );
  const title = await firefoxVerdict(d, manifest.browser_specific_settings.gecko.id, fs.mkdtempSync("test-output/f"));
  assert.equal(title, "PASS");
  console.log(
    "Firefox feed, extraction, star, media players and Patreon fallback passed",
  );
} finally {
  server.close();
}
