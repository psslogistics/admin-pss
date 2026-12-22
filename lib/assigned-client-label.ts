type ClientIdentity = {id:string;name:string};
const normalized=(name:string)=>name.trim().replace(/\s+/g," ").toLocaleLowerCase("en-IN");
export function assignedClientLabel(clients:readonly ClientIdentity[],id:string,fallback="Assigned client") {
 const client=clients.find(item=>item.id===id);
 if(!client)return fallback;
 const name=client.name.trim()||fallback;
 const duplicates=clients.filter(item=>normalized(item.name)===normalized(client.name)&&item.id!==id);
 if(!duplicates.length&&client.name.trim())return name;
 let length=Math.min(8,id.length);
 while(length<id.length&&duplicates.some(item=>item.id.slice(0,length)===id.slice(0,length)))length++;
 return `${name} · ID ${id.slice(0,length)}`;
}
