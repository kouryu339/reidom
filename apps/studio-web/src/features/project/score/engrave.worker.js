import createModule from "verovio/wasm";
import { VerovioToolkit } from "verovio/esm";
import { scoreMEI } from "./notation.js";

let toolkit;
self.onmessage=async ({data})=>{
  try {
    if(data.parts){
      const bars=[];
      const mei=scoreMEI(data.parts,data.timing,data.piano,data.title,bars);
      toolkit=new VerovioToolkit(await createModule());
      const large=!data.piano && data.parts.length>5;
      const width=large?2900:2180;
      toolkit.setOptions({pageWidth:width,pageHeight:Math.round(width*1.32),scale:40,
        header:"none",footer:"none",svgViewBox:true,breaks:"auto",spacingStaff:8,
        spacingSystem:7,adjustPageHeight:false,justifyVertically:true});
      if(!toolkit.loadData(mei))throw Error("Invalid MEI");
      const pages=toolkit.getPageCount();
      if(!pages||pages>128)throw Error("PDF: 1–128 pages");
      const starts=data.screen?bars.map(tick=>({tick,page:toolkit.getPageWithElement("rdm-"+tick)})):null;
      self.postMessage({pages,starts});
    }else{
      self.postMessage({page:data.page,svg:toolkit.renderToSVG(data.page)});
    }
  }catch(e){self.postMessage({error:String(e)});}
};
