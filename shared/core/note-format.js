/* Format 3 only. One text representation; immutable decoded records and cached bubble text. */
const imFormat = (() => {
  const header = '#!im-style-editor 3';
  const encoding = '#!encoding utf-8';
  const controls = new Set(['@@IM:SETTINGS', '@@IM:END-SETTINGS', '@@IM:REPLY', '@@IM:END-REPLY', '@@IM:DRAFT', '@@IM:END-DRAFT', '@@IM:BUBBLE', '@@IM:CONTENT', '@@IM:END']);
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const clone = value => JSON.parse(JSON.stringify(value));
  const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{21}[AQgw]$/.test(value);
  function newId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  const newMessage = text => ({ id: newId(), text, reactions: [] });
  function createMessage(text,reactions=[],replyTo=null) {
    return {id:newId(),text,reactions,createdAt:new Date().toISOString(),...(replyTo?{replyTo}:{})};
  }
  const validTrashDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
  function trashDate(date = new Date()) {
    return [date.getFullYear(),date.getMonth()+1,date.getDate()].map((part,i)=>String(part).padStart(i?2:4,'0')).join('-');
  }
  function validateReply(reply) {
    if (!object(reply) || !validId(reply.id) || typeof reply.text !== 'string' || typeof reply.noteId !== 'string' || ('createdAt' in reply && typeof reply.createdAt!=='string') || ('metadata' in reply && (!object(reply.metadata)||['id','text','createdAt'].some(key=>Object.hasOwn(reply.metadata,key))))) throw new Error('Invalid reply reference');
    if(reply.metadata)validateMessages([{...reply.metadata,id:reply.id,text:reply.text,reactions:reply.metadata.reactions??[],...(reply.createdAt?{createdAt:reply.createdAt}:{})}]);
  }
  function validateMessages(messages) {
    if (!Array.isArray(messages)) throw new Error('Messages must be an array');
    const ids = new Set();
    for (const message of messages) {
      if (!object(message) || !validId(message.id) || ids.has(message.id) || typeof message.text !== 'string' ||
          !Array.isArray(message.reactions) || !message.reactions.every(tag => typeof tag === 'string') ||
          ('createdAt' in message && typeof message.createdAt !== 'string') ||
          ('trashedOn' in message && !validTrashDate(message.trashedOn)) ||
          ('title' in message && typeof message.title !== 'string') ||
          ('separatorAfter' in message && typeof message.separatorAfter !== 'string')) throw new Error('Invalid or duplicate bubble metadata');
      if (Object.hasOwn(message,'replyTo')) validateReply(message.replyTo);
      ids.add(message.id);
    }
  }
  function validateSettings(settings) {
    if (!object(settings)) throw new Error('Settings must be an object');
    for (const key of ['bubbleTheme','backgroundTheme','artwork','paragraphSpacing']) if (key in settings && typeof settings[key] !== 'string') throw new Error('Invalid setting ' + key);
    if ('wallpaper' in settings && typeof settings.wallpaper !== 'boolean') throw new Error('Wallpaper must be boolean');
    if ('scale' in settings && (typeof settings.scale !== 'number' || !Number.isFinite(settings.scale) || settings.scale <= 0)) throw new Error('Scale must be positive');
    for (const key of ['reactionOrder','deletedEmojis']) if (key in settings && (!Array.isArray(settings[key]) || !settings[key].every(tag => typeof tag === 'string'))) throw new Error('Invalid emoji settings');
  }
  const logical = line => line.endsWith('\r') ? line.slice(0, -1) : line;
  // Optional ASCII punctuation is accepted as decoration, never as a boundary.
  const decoration = line => /^[\t\x20-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]*$/.test(line);
  const encodeBody = text => text.split('\n').map(line => line.startsWith('\\') || controls.has(logical(line)) ? '\\' + line : line).join('\n');
  const decodeBody = text => text.split('\n').map(line =>
    line.startsWith('\\\\') || (line.startsWith('\\') && controls.has(logical(line.slice(1)))) ? line.slice(1) : line).join('\n');
  const statuses = ['edited','copied','exported'];
  const editDate = value => typeof value==='string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && Number.isFinite(Date.parse(value)) ? value : undefined;
  const validSourceRef = pair => Array.isArray(pair)&&pair.length===2&&typeof pair[0]==='string'&&typeof pair[1]==='string'&&!!pair[1];
  function groupSourceRefs(refs) {
    const groups=new Map();
    for(const pair of refs){
      if(!validSourceRef(pair))continue;
      const [noteId,messageId]=pair;
      if(!groups.has(noteId))groups.set(noteId,new Set());
      groups.get(noteId).add(messageId);
    }
    return groups;
  }
  const uniqueSourceRefs = refs => Array.from(groupSourceRefs(refs)).flatMap(([noteId,ids])=>Array.from(ids,id=>[noteId,id]));
  function readSourceRefs(value){
    if(Array.isArray(value))return value.every(validSourceRef)?value:value.filter(validSourceRef);
    if(!object(value))return [];
    return Object.entries(value).flatMap(([noteId,ids])=>Array.isArray(ids)?ids.filter(id=>typeof id==='string'&&id).map(id=>[noteId,id]):[]);
  }
  const hasLegacySources = message => ['forwarding','mergeSources','importedStatusCleared'].some(key=>Object.hasOwn(message,key));
  const isImported = message => !message.importedStatusCleared && (message.imported===true || !!message.forwarding);
  function sourceRefs(message) {
    const refs=readSourceRefs(message.sourceRefs);
    if(!hasLegacySources(message))return refs;
    const all=[...refs],seen=new Set();
    function addForwarding(source){
      while(object(source)&&!seen.has(source)){
        seen.add(source);all.push([source.sourceNoteId,source.sourceMessageId]);source=source.previous;
      }
    }
    addForwarding(message.forwarding);
    return uniqueSourceRefs(all);
  }
  function normalizeReply(reply) {
    if(!object(reply?.metadata))return reply;
    let metadata=normalizeMessage(reply.metadata);
    // Historical snapshots emitted this link beyond the saved quote depth.
    if(Object.hasOwn(metadata,'replyToReference')){
      const {replyToReference,...rest}=metadata;
      if(!Object.keys(rest).length){const {metadata:empty,...quote}=reply;return quote;}
      metadata=rest;
    }
    return metadata===reply.metadata?reply:{...reply,metadata};
  }
  const normalizeMessage = message => {
    const legacySources=hasLegacySources(message),grouped=object(message.sourceRefs),reply=normalizeReply(message.replyTo);
    if(!legacySources&&!grouped&&reply===message.replyTo&&!Object.hasOwn(message,'editedAt')&&statuses.every(flag=>!Object.hasOwn(message,flag)||message[flag]===true))return message;
    const result = {...message};
    if(reply!==message.replyTo)result.replyTo=reply;
    if(legacySources||grouped){
      const refs=sourceRefs(message);
      if(refs.length)result.sourceRefs=refs;else delete result.sourceRefs;
    }
    if(legacySources){
      if(isImported(message))result.imported=true;else delete result.imported;
      delete result.forwarding;delete result.mergeSources;delete result.importedStatusCleared;
    }
    if(Object.hasOwn(result,'editedAt')) {
      result.edited=true;
      const legacy=editDate(result.editedAt);
      if(legacy&&!editDate(result.lastEditedAt))result.lastEditedAt=legacy;
    }
    delete result.editedAt;
    for(const flag of statuses) if(Object.hasOwn(result,flag)) result[flag]=true;
    return result;
  };
  const title = message => typeof message?.title==='string'?message.title:'';
  const withTitle = (message,value) => {
    if(typeof value!=='string')throw new Error('Title must be text');
    if(!value.trim()){if(!Object.hasOwn(message,'title'))return message;const next={...message};delete next.title;return next;}
    return message.title===value?message:{...message,title:value};
  };
  const editMessage = (message,text,nextTitle) => {
    const titled=nextTitle===undefined?message:withTitle(message,nextTitle);
    const textChanged=message.text!==text;
    if(!textChanged&&titled===message)return message;
    const result={...normalizeMessage(titled),text,lastEditedAt:new Date(Date.now()).toISOString().slice(0,16)+'Z'};
    if(textChanged){result.edited=true;delete result.copied;delete result.exported;}
    return result;
  };
  const mergeText = messages => messages.map((message,index)=>index&&title(message)?title(message)+'\n'+message.text:message.text).join('\n\n');
  function mergeContent(messages){
    const first=normalizeMessage(messages[0]);
    const combined={...editMessage(first,mergeText(messages)),reactions:[...new Set(messages.flatMap(message=>message.reactions))],edited:true};
    delete combined.sourceRefs;
    delete combined.noteId;
    if(messages.some(isImported))combined.imported=true;
    delete combined.copied;delete combined.exported;
    return combined;
  }
  const bubbleFields = { id: 'id', createdAt: 'created', title:'title', edited: 'edited', copied:'copied', exported:'exported', reactions: 'reactions', separatorAfter: 'separator-after', forwarding: 'forwarding', replyTo: 'reply-to' };
  const settingsFields = { bubbleTheme: 'bubble-theme', backgroundTheme: 'background-theme', wallpaper: 'wallpaper', artwork: 'artwork', scale: 'scale', reactionOrder: 'reaction-order', deletedEmojis: 'deleted-emojis' };
  function encodeReply(reply){
    if(!object(reply?.metadata))return reply;
    const metadata=encodeSourceGroups(reply.metadata);
    return metadata===reply.metadata?reply:{...reply,metadata};
  }
  function encodeSourceGroups(message){
    const reply=encodeReply(message.replyTo),refs=message.sourceRefs;
    if(!Array.isArray(refs)&&reply===message.replyTo)return message;
    const encoded={...message};
    if(reply!==message.replyTo)encoded.replyTo=reply;
    if(Array.isArray(refs)){
      const groups=groupSourceRefs(refs);
      if(groups.size)encoded.sourceRefs=Object.fromEntries(Array.from(groups,([noteId,ids])=>[noteId,Array.from(ids)]));
      else delete encoded.sourceRefs;
    }
    return encoded;
  }
  const encodeMessage = record => encodeSourceGroups(normalizeMessage(record));
  const valueText = value => typeof value === 'string' && /^[A-Za-z0-9_.:+-]+$/.test(value) && !/^(?:true|false|null|[-+]?\d)/.test(value) ? value : JSON.stringify(value);
  function fields(record, mapping, extrasName) {
    const lines = [], extras = Object.create(null);
    const isBubble = extrasName === 'extra-metadata';
    const editStamp = isBubble && record.edited ? editDate(record.lastEditedAt) : undefined;
    // Older format-3 readers already accept an ISO timestamp on the edited line.
    const inlineEdit = editStamp && !/[^0-9TZz.:+-]/.test(editStamp) ? editStamp : undefined;
    for (const [key, label] of Object.entries(mapping)) if (Object.hasOwn(record, key)) {
      // IDs and timestamps are readable bare tokens; string parsing is field-aware.
      const value = record[key];
      if (isBubble && statuses.includes(key)) {lines.push(key === 'edited' && inlineEdit ? `edited: ${inlineEdit}` : label);continue;}
      if (isBubble && key === 'reactions' && value.length === 0) continue;
      if (isBubble && key === 'title') {lines.push('title: '+JSON.stringify(value).replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029'));continue;}
      lines.push(label + ': ' + (typeof value === 'string' && ['id','createdAt'].includes(key) && /^[A-Za-z0-9_.:+-]+$/.test(value) ? value : valueText(value)));
    }
    for (const [key, value] of Object.entries(record)) {
      if (Object.hasOwn(mapping, key) || (isBubble && key === 'text') || (inlineEdit && key === 'lastEditedAt')) continue;
      extras[key] = value;
    }
    if (Object.keys(extras).length) lines.push(extrasName + ': ' + JSON.stringify(extras));
    return lines;
  }
  const messageText = new WeakMap(), bubbleText = new WeakMap(), settingText = new WeakMap(), orderCache = new WeakMap();
  function compactBoardOrder(messages,settings){
    const order=settings?.mosaicCardOrder;
    if(!object(settings)||!Array.isArray(order))return settings;
    const cached=orderCache.get(settings);
    if(cached?.messages===messages)return cached.settings;
    const remaining=new Set(messages.map(message=>message.id));
    const liveOrder=order.filter(id=>remaining.delete(id));
    let result=settings;
    if(!liveOrder.length||liveOrder.length!==order.length){
      result={...settings};
      if(liveOrder.length)result.mosaicCardOrder=liveOrder;else delete result.mosaicCardOrder;
    }
    orderCache.set(settings,{messages,settings:result});
    if(result!==settings)orderCache.set(result,{messages,settings:result});
    return result;
  }
  function bubble(original) {
    if (!bubbleText.has(original)) {
      const message=encodeMessage(original);
      bubbleText.set(original,['@@IM:BUBBLE', ...fields(message,bubbleFields,'extra-metadata'),
        '@@IM:CONTENT','','',encodeBody(message.text),'',''].join('\n')+'\n');
    }
    return bubbleText.get(original);
  }
  function bubbles(messages) {
    if (messageText.has(messages)) return messageText.get(messages);
    validateMessages(messages);
    const text=messages.map(bubble).join('');
    messageText.set(messages,text);return text;
  }
  function settingsText(settings) {
    if (!settingText.has(settings)) {
      validateSettings(settings);
      settingText.set(settings,[header,encoding,'','@@IM:SETTINGS',...fields(settings,settingsFields,'extra-settings'),'@@IM:END-SETTINGS',''].join('\n')+'\n');
    }
    return settingText.get(settings);
  }
  function portable(messages,settings,draft='',reply=null) {
    if(typeof draft!=='string')throw new Error('Draft must be text');
    let prefix=settingsText(compactBoardOrder(messages,settings));
    if(reply!==null){validateReply(reply);prefix+='@@IM:REPLY\n'+JSON.stringify(encodeReply(normalizeReply(reply)))+'\n@@IM:END-REPLY\n\n';}
    if(draft.length)prefix+=['@@IM:DRAFT','','',encodeBody(draft),'','','@@IM:END-DRAFT',''].join('\n')+'\n';
    return prefix+bubbles(messages)+'@@IM:END\n';
  }
  function parseFields(lines, mapping, extrasName) {
    const inverse = Object.fromEntries(Object.entries(mapping).map(([key, label]) => [label, key]));
    const record = {}, seen = new Set();
    for (const line of lines) {
      if (controls.has(line) || /^@@IM:/.test(line) || /^#!/.test(line)) throw new Error('Unexpected control line in metadata');
      // Optional punctuation is decoration, never the start/end of message text.
      if (decoration(line)) continue;
      const status=extrasName==='extra-metadata' && /^(edited|copied|exported)(?::.*)?$/.exec(line);
      if(status){
        if(seen.has(status[1]))throw new Error('Duplicate status');
        seen.add(status[1]);record[status[1]]=true;
        if(status[1]==='edited'){
          const stamp=editDate(line.slice(7).trim().replace(/^"|"$/g,''));
          if(stamp&&!Object.hasOwn(record,'editedAt'))record.editedAt=stamp;
        }
        continue;
      }
      const match = /^([a-z][a-z-]*): ([\s\S]*)$/.exec(line);
      if (!match) throw new Error('Malformed metadata field or prose outside message text');
      if (!Object.hasOwn(inverse, match[1]) && match[1] !== extrasName) throw new Error('Unknown metadata field; use ' + extrasName);
      if (seen.has(match[1])) throw new Error('Duplicate metadata field');
      const [, label, raw] = match;
      seen.add(label);
      let value;
      if(label==='title'&&!raw.startsWith('"'))throw new Error('Title must be a quoted string');
      if (['id','created','edited'].includes(label) && !raw.startsWith('"')) value = raw;
      else if (/^[A-Za-z][A-Za-z0-9_.+-]*$/.test(raw) && !['true','false','null'].includes(raw)) value = raw;
      else value = JSON.parse(raw);
      if (label === extrasName) {
        if (!object(value)) throw new Error('Extra metadata must be an object');
        for (const [key, item] of Object.entries(value)) {
          if(extrasName==='extra-metadata'&&statuses.includes(key)){if(Object.hasOwn(record,key))throw new Error('Duplicate status');record[key]=true;continue;}
          if (Object.hasOwn(mapping,key) || (extrasName === 'extra-metadata' && key === 'text')) throw new Error('Extra metadata shadows a reserved field');
          Object.defineProperty(record, key, { value: item, enumerable: true, writable: true, configurable: true });
        }
      } else record[inverse[label]] = value;
    }
    return record;
  }
  function parseDocument(text) {
    if (typeof text !== 'string') text = '';
    // Recognize unsupported archival documents, but never read/migrate their data.
    if (!/^#!im-style-editor\b/m.test(text) && !/^@@IM:/m.test(text)) return { kind: 'plain' };
    try {
      const rows = [];
      let start = 0;
      for (let i = 0; i < text.length; i++) if (text[i] === '\n') {
        rows.push({ line: logical(text.slice(start, i)), start, next: i + 1 }); start = i + 1;
      }
      if (start < text.length) rows.push({ line: logical(text.slice(start)), start, next: text.length });
      let i = 0;
      const headerLine = expected => {
        while (i < rows.length && decoration(rows[i].line)) i++;
        if (rows[i++]?.line !== expected) throw new Error('Unsupported format or encoding header; only format 3 is supported; use Archive to export older notes');
      };
      headerLine(header); headerLine(encoding);
      const seek = expected => {
        while (i < rows.length && !controls.has(rows[i].line)) {
          if (!decoration(rows[i].line)) throw new Error('Unexpected text outside records');
          i++;
        }
        if (rows[i++]?.line !== expected) throw new Error('Missing control line ' + expected);
      };
      seek('@@IM:SETTINGS');
      const settingLines = [];
      while (i < rows.length && rows[i].line !== '@@IM:END-SETTINGS') settingLines.push(rows[i++].line);
      if (rows[i++]?.line !== '@@IM:END-SETTINGS') throw new Error('Unclosed settings');
      const settings = parseFields(settingLines, settingsFields, 'extra-settings');
      validateSettings(settings);
      const messages = [];
      let draft='',draftSeen=false,reply=null;
      while (true) {
        // Optional decoration outside records has no structural meaning.
        while (i < rows.length && !controls.has(rows[i].line)) {
          if (!decoration(rows[i].line)) throw new Error('Unexpected text outside records');
          i++;
        }
        if(rows[i]?.line==='@@IM:REPLY'){
          if(reply!==null||draftSeen||messages.length)throw new Error('Reply must appear once, before draft and bubbles');
          i++;reply=JSON.parse(rows[i++]?.line);validateReply(reply);reply=normalizeReply(reply);
          if(rows[i++]?.line!=='@@IM:END-REPLY')throw new Error('Missing reply end');continue;
        }
        if(rows[i]?.line==='@@IM:DRAFT'){
          if(draftSeen||messages.length)throw new Error('Draft must appear once, before bubbles');
          draftSeen=true;const marker=rows[i++];
          while(i<rows.length&&rows[i].line!=='@@IM:END-DRAFT'){
            if(controls.has(rows[i].line))throw new Error('Unexpected control inside draft');i++;
          }
          const end=rows[i++];if(!end)throw new Error('Missing draft end');
          const framed=text.slice(marker.next,end.start);
          if(framed.length<5||!framed.startsWith('\n\n')||!framed.endsWith('\n\n\n'))throw new Error('Missing draft framing');
          draft=decodeBody(framed.slice(2,-3));continue;
        }
        if (rows[i]?.line === '@@IM:END') { i++; break; }
        if (rows[i++]?.line !== '@@IM:BUBBLE') throw new Error('Missing bubble or document end');
        const metadata = [];
        while (i < rows.length && rows[i].line !== '@@IM:CONTENT') metadata.push(rows[i++].line);
        const textMarker = rows[i++];
        if (textMarker?.line !== '@@IM:CONTENT' || textMarker.next === text.length) throw new Error('Missing text control line');
        const bodyStart = textMarker.next;
        while (i < rows.length && !['@@IM:BUBBLE','@@IM:END'].includes(rows[i].line)) {
          if (controls.has(rows[i].line)) throw new Error('Unexpected control line inside a message');
          i++;
        }
        const end = rows[i];
        if (!end) throw new Error('Missing next bubble or document end');
        const framed = text.slice(bodyStart, end.start);
        // Two empty lines precede the payload. After it, one line terminator
        // plus two empty lines precede the end marker. Never trim the payload.
        if (framed.length < 5 || !framed.startsWith('\n\n') || !framed.endsWith('\n\n\n')) throw new Error('Missing content framing blank lines');
        const message = parseFields(metadata, bubbleFields, 'extra-metadata');
        if (!Object.hasOwn(message, 'reactions')) message.reactions = [];
        messages.push(normalizeMessage({ ...message, text: decodeBody(framed.slice(2, -3)) }));
      }
      if (rows.slice(i).some(row => !decoration(row.line))) throw new Error('Unexpected data after document end');
      validateMessages(messages);
      return { kind: 'portable', messages, settings, draft, reply };
    } catch (error) { return { kind: 'damaged', error: error.message, text }; }
  }
  const fromPlainText = text => {
    if (!text) return [];
    const spans = []; let start = 0;
    for (const match of text.matchAll(/\r?\n[ \t]*\r?\n(?:[ \t]*\r?\n)*/g)) {
      const end = match.index + match[0].length;
      if (match.index === start || end === text.length) continue;
      spans.push({start,end:match.index}); start = end;
    }
    spans.push({start,end:text.length});
    return spans.map((span,index) => ({...newMessage(text.slice(span.start,span.end)),separatorAfter:index<spans.length-1?text.slice(span.end,spans[index+1].start):''}));
  };
  const serialize = messages => messages.map((message,index) => message.text + (index<messages.length-1 ? message.separatorAfter ?? '\n' : '')).join('');
  const preview = messages => {
    let text='';
    for(let i=0;i<messages.length&&text.length<160;i++){
      text+=messages[i].text.slice(0,160-text.length);
      if(i<messages.length-1&&text.length<160)text+=(messages[i].separatorAfter??'\n').slice(0,160-text.length);
    }
    return text||' ';
  };
  // These caches are temporary working memory, never extra fields in the saved note.
  let inspectedText, inspectedResult;
  const notes=new WeakMap();
  function inspect(text) {
    text=typeof text==='string'?text:'';
    if(text!==inspectedText || !inspectedResult){inspectedText=text;inspectedResult=parseDocument(text);}
    return inspectedResult;
  }
  function state(note) {
    const text=note?.content?.text??'', previous=notes.get(note);
    if(previous?.text===text)return previous;
    const parsed=inspect(text), portable=parsed.kind==='portable';
    const all=portable?parsed.messages:parsed.kind==='plain'?fromPlainText(text):[];
    const result={text,kind:parsed.kind,...partition(all),
      settings:portable?parsed.settings:{},draft:portable?parsed.draft:'',reply:portable?parsed.reply:null};
    notes.set(note,result);return result;
  }
  function partition(all) {
    const trash=all.filter(message=>message.trashedOn);
    return {all,trash,messages:trash.length?all.filter(message=>!message.trashedOn):all};
  }
  const readMessages=note=>state(note).messages;
  const readTrash=note=>state(note).trash;
  const readSettings=note=>state(note).settings;
  const readDraft=note=>state(note).draft;
  const readReply=note=>state(note).reply;
  const isCurrent=(note,messages,settings)=>{
    const saved=state(note);
    return saved.kind==='portable' && saved.messages===messages &&
      JSON.stringify(compactBoardOrder(saved.all,saved.settings))===JSON.stringify(compactBoardOrder(saved.all,settings));
  };
  function write(note,messages,settings,draft=readDraft(note),reply=readReply(note)) {
    const previous=state(note);
    if(messages!==previous.messages)messages=messages.map(normalizeMessage);
    let records=messages;
    if(previous.trash.length){
      settings=preserveTrashPins(previous,settings);
      if(messages===previous.messages)records=previous.all;
      else {
        const ids=new Set(messages.map(message=>message.id));
        let next=0;
        records=[];
        for(const message of previous.all){
          if(message.trashedOn)records.push(message);
          else if(ids.has(message.id))records.push(messages[next++]);
        }
        records=records.concat(messages.slice(next));
      }
    }
    return writeRecords(note,previous,{all:records,messages,trash:previous.trash},settings,draft,reply);
  }
  function preserveTrashPins(previous,settings){
    if(settings===previous.settings)return settings;
    const pins=Array.isArray(settings.pinnedMessageIds)?settings.pinnedMessageIds:settings.pinnedMessageId?[settings.pinnedMessageId]:[];
    const previousPins=Array.isArray(previous.settings.pinnedMessageIds)?previous.settings.pinnedMessageIds:previous.settings.pinnedMessageId?[previous.settings.pinnedMessageId]:[];
    if(!previousPins.length)return settings;
    const trashed=new Set(previous.trash.map(message=>message.id));
    const kept=previousPins.filter(id=>trashed.has(id)&&!pins.includes(id));
    return kept.length?{...settings,pinnedMessageIds:pins.concat(kept)}:settings;
  }
  function writeTrash(note,ids,action,draft=readDraft(note),reply=readReply(note)) {
    const previous=state(note), date=action==='move'?trashDate():null;
    if(!['move','restore','delete'].includes(action))throw new Error('Invalid Trash action');
    const removed=new Set(), records=[];
    let changed=false;
    for(const message of previous.all){
      if(!ids.has(message.id)||!!message.trashedOn===(action==='move')){records.push(message);continue;}
      changed=true;
      if(action==='move')records.push({...message,trashedOn:date});
      else if(action==='restore'){
        const {trashedOn,...restored}=message;
        records.push(restored);
      } else removed.add(message.id);
    }
    if(!changed)return false;
    let settings=previous.settings;
    if(removed.size&&(Array.isArray(settings.pinnedMessageIds)||removed.has(settings.pinnedMessageId))){
      settings={...settings};
      if(Array.isArray(settings.pinnedMessageIds)){
        settings.pinnedMessageIds=settings.pinnedMessageIds.filter(id=>!removed.has(id));
        if(!settings.pinnedMessageIds.length)delete settings.pinnedMessageIds;
      }
      if(removed.has(settings.pinnedMessageId))delete settings.pinnedMessageId;
    }
    writeRecords(note,previous,partition(records),settings,draft,reply);
    return true;
  }
  function writeRecords(note,previous,records,settings,draft,reply) {
    if(previous.kind==='damaged')throw new Error('Malformed records: original text was not changed');
    const {all,messages}=records;
    reply=normalizeReply(reply);
    settings=compactBoardOrder(all,settings);
    const text=portable(all,settings,draft,reply);
    const content={...note.content,text};
    // Delete only this editor's obsolete mirrors; retain title, references and other editors' data.
    delete content.appendEditorMessageData;delete content.appendEditorMessages;delete content.appendEditorSettings;
    if(note.clientData?.imStyleEditor){const data={...note.clientData};delete data.imStyleEditor;note.clientData=data;}
    if(messages!==previous.messages || !Object.hasOwn(content,'preview_plain'))content.preview_plain=preview(messages);
    content.preview_html=undefined;note.content=content;
    const saved={kind:'portable',settings,draft,reply};
    notes.set(note,{...saved,...records,text});inspectedText=text;inspectedResult={...saved,messages:all};
    return note;
  }
  const recover=()=>null;
  const restore=()=>{throw new Error('Damaged format 3 records require manual repair');};
  return {validateReply,title,withTitle,mergeText,mergeContent,readReply,normalizeMessage,encodeMessage,uniqueSourceRefs,sourceRefs,isImported,editMessage,readDraft,newId,createMessage,validId,validateMessages,serialize,portable,inspect,fromPlainText,readMessages,readTrash,readSettings,isCurrent,write,writeTrash,recover,restore};
})();
