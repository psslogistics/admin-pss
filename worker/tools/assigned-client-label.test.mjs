import assert from "node:assert/strict";
import test from "node:test";
import {assignedClientLabel} from "../../lib/assigned-client-label.ts";
test("same display name uses distinct stable ID prefixes including common-prefix clients",()=>{
 const clients=[{id:"aaaaaaaa-1111",name:"Same Name"},{id:"aaaaaaaa-2222",name:" same  name "},{id:"bbbbbbbb-1111",name:"Other"}];
 assert.equal(assignedClientLabel(clients,clients[0].id),"Same Name · ID aaaaaaaa-1");
 assert.equal(assignedClientLabel(clients,clients[1].id),"same  name · ID aaaaaaaa-2");
 assert.equal(assignedClientLabel(clients,clients[2].id),"Other");
 assert.equal(assignedClientLabel([...clients].reverse(),clients[0].id),assignedClientLabel(clients,clients[0].id));
 assert.equal(assignedClientLabel(clients,"foreign"),"Assigned client");
});
