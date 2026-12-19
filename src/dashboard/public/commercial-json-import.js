// A later selection or edit supersedes every earlier asynchronous file read.
export function createJsonImport({records,message,reset,loading,success}) {
  let revision=0, pending=false;
  function setLoading(value){pending=value;loading(value);}
  function invalidate(){
    revision++;
    if(pending)message.textContent="";
    setLoading(false);reset();
  }
  async function load(file){
    invalidate();
    const current=revision;
    if(!file)return;
    if(file.size>90000){message.textContent="Choose a JSON file under 90 KB.";return;}
    setLoading(true);
    message.textContent="Loading file…";
    try{
      const value=await file.text();
      if(current!==revision)return;
      records.value=value;message.textContent=success;
    }catch{
      if(current===revision)message.textContent="The file could not be read.";
    }finally{
      if(current===revision)setLoading(false);
    }
  }
  return {load,invalidate,isLoading:()=>pending};
}
