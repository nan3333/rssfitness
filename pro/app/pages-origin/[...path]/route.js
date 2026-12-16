import {assets} from "../../../lib/server/landing.js";

// Fetch only known landing assets. No browser cookies, auth headers, query
// strings or redirects are sent to GitHub Pages.
export async function GET(request,{params}) {
  const asset=(await params).path.join("/");
  const base=process.env.PAGES_ORIGIN;
  if(!base || !assets.includes(asset) || !/^https:\/\/[a-z0-9-]+\.github\.io\/(?:[a-z0-9._-]+\/)?$/i.test(base))
    return new Response(null,{status:404});
  try {
    const response=await fetch(new URL(asset,base),{redirect:"error",signal:AbortSignal.timeout(5000)});
    if(!response.ok)throw Error();
    const types={html:"text/html; charset=utf-8",js:"text/javascript",css:"text/css",png:"image/png"};
    return new Response(response.body,{headers:{
      "Content-Type":types[asset.split(".").pop()],
      "Cache-Control":"public, max-age=60, s-maxage=300"
    }});
  }catch{
    return new Response(null,{status:307,headers:{Location:"/landing/"+asset}});
  }
}
