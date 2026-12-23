import {createWorker} from 'tesseract.js';import {fileURLToPath} from 'node:url';
export class PdfOcr{
 constructor({languagePath=fileURLToPath(new URL('./native/pdf-ocr',import.meta.url))}={}){this.languagePath=languagePath;this.workers=new Set();}
 async recognize(png,signal){signal?.throwIfAborted();let worker,aborted;
  const cancelled=new Promise((resolve,reject)=>{aborted=()=>{void worker?.terminate();reject(signal.reason||Error('OCR cancelled.'));};signal?.addEventListener('abort',aborted,{once:true});});
  // Cancellation may happen while the worker is still initializing, before the
  // recognition race is attached. Keep that rejection handled during startup.
  void cancelled.catch(()=>{});
  try{worker=await createWorker('eng',1,{langPath:this.languagePath,gzip:false,cacheMethod:'none'});this.workers.add(worker);signal?.throwIfAborted();await worker.setParameters({user_defined_dpi:'288'});const {data}=await Promise.race([worker.recognize(Buffer.from(png),{pdfTextOnly:true},{text:true,pdf:true}),cancelled]);if(!data.pdf||!data.text?.trim())throw Error('OCR found no readable English text. The PDF is unchanged.');return {bytes:new Uint8Array(data.pdf),text:data.text,confidence:data.confidence};
  }finally{signal?.removeEventListener('abort',aborted);if(worker){this.workers.delete(worker);await worker.terminate().catch(()=>{});}}
 }
 async close(){await Promise.allSettled([...this.workers].map(w=>w.terminate()));this.workers.clear();}
}
