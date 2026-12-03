/* A local ProseMirror field with a small imperative bridge for both interfaces. */
const imRichField=(()=>{
  const {schema}=imMarkdown,{EditorView,Decoration,DecorationSet}=imRichDeps.view,{EditorState,Selection,TextSelection}=imRichDeps.state;
  const C=imRichDeps.commands,K=imMarkdownCommands;let live=0;
  function plainDoc(text){const content=[];text.split(/\r\n?|\n/).forEach((part,i)=>{if(i)content.push(schema.nodes.hard_break.create());if(part)content.push(schema.text(part));});return schema.nodes.doc.create(null,schema.nodes.paragraph.create(null,content));}
  function moveTask(view,positions,item,target,after){
    if(!target||item===target||item.parentElement!==target.parentElement)return;
    const state=view.state,from=positions.get(item)?.(),to=positions.get(target)?.();
    if(typeof from!=='number'||typeof to!=='number')return;
    const origin=state.doc.resolve(from),destination=state.doc.resolve(to);
    if(!origin.sameParent(destination))return;
    const task=origin.nodeAfter,sibling=destination.nodeAfter;
    if(task?.type!==schema.nodes.list_item||task.attrs.checked===null||sibling?.type!==schema.nodes.list_item)return;
    const end=from+task.nodeSize,boundary=to+(after?sibling.nodeSize:0);
    if(boundary===from||boundary===end)return;
    const tr=state.tr.delete(from,end),position=tr.mapping.map(boundary);
    tr.insert(position,task);
    const {selection}=state;
    if(selection instanceof TextSelection&&selection.from>from&&selection.to<end){
      tr.setSelection(TextSelection.create(tr.doc,position+selection.anchor-from,position+selection.head-from));
      tr.setStoredMarks(state.storedMarks);
    }
    view.dispatch(imRichDeps.history.closeHistory(tr));
  }
  function taskGrip(root,getView,positions,editingContext){
    const document=root.ownerDocument;
    let drag=null,hovered=null,gripPress=null;
    function showGrip(next=null){
      if(next===hovered)return;
      hovered?.removeAttribute('data-task-grip');
      hovered=next;
      hovered?.setAttribute('data-task-grip','');
    }
    function cancel(invalidatedItem){
      if(!invalidatedItem||hovered?.parentElement===invalidatedItem)showGrip();
      if(!drag||(invalidatedItem&&invalidatedItem!==drag.item&&invalidatedItem!==drag.target))return;
      const {id,target,handle,item}=drag;
      drag=null;
      delete item.dataset.taskDragging;
      if(target)delete target.dataset.taskDrop;
      document.removeEventListener('keydown',escape,true);
      if(handle.hasPointerCapture(id))handle.releasePointerCapture(id);
    }
    function escape(event){
      if(event.key!=='Escape')return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
    }
    function aim(event){
      const {item}=drag;
      const list=item.parentElement;
      let target=document.elementFromPoint(event.clientX,event.clientY)?.closest('li');
      while(target&&target.parentElement!==list)target=target.parentElement?.closest('li');
      if(target===item)target=null;
      if(drag.target!==target&&drag.target)delete drag.target.dataset.taskDrop;
      drag.target=target;
      if(!target)return;
      const bounds=target.getBoundingClientRect();
      drag.after=event.clientY>=bounds.top+bounds.height/2;
      const side=drag.after?'after':'before';
      if(target.dataset.taskDrop!==side)target.dataset.taskDrop=side;
    }
    const current=()=>editingContext()===drag.context&&getView().state.doc===drag.doc;
    function gripAt(event){
      if(event.pointerType==='touch'||editingContext()===null)return null;
      const check=event.target.closest('.im-md-check');
      if(!check||check.disabled||check.parentElement.parentElement?.children.length<2)return null;
      const bounds=check.getBoundingClientRect(),offset=event.clientX-bounds.left;
      return offset>=0&&offset<bounds.width*(12/44)?check:null;
    }
    root.addEventListener('pointerdown',event=>{
      gripPress=null;
      const handle=gripAt(event);
      if(!handle||event.button!==0||!event.isPrimary)return;
      const context=editingContext();
      event.preventDefault();
      cancel();
      showGrip(handle);
      gripPress=handle;
      drag={handle,item:handle.parentElement,id:event.pointerId,x:event.clientX,y:event.clientY,context,
        doc:getView().state.doc,active:false,target:null};
      handle.setPointerCapture(event.pointerId);
    });
    root.addEventListener('pointermove',event=>{
      if(!drag){showGrip(gripAt(event));return;}
      if(drag.id!==event.pointerId)return;
      if(!current()){cancel();return;}
      if(!drag.active){
        if(Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<6)return;
        drag.active=true;
        drag.item.dataset.taskDragging='';
        document.addEventListener('keydown',escape,true);
      }
      aim(event);
    });
    root.addEventListener('pointerup',event=>{
      if(drag?.id!==event.pointerId)return;
      const drop=drag.active&&current();
      if(drop)aim(event);
      const {item,target,after}=drag;
      cancel();
      if(drop)moveTask(getView(),positions,item,target,after);
    });
    const lost=event=>{if(drag?.id===event.pointerId)cancel();};
    root.addEventListener('pointercancel',lost);
    root.addEventListener('lostpointercapture',lost);
    root.addEventListener('pointerleave',()=>{if(!drag)showGrip();});
    return {cancel,suppressClick:check=>check===gripPress};
  }
  function composerWrapping(){
    const cjk=/[\p{Script=Han}\u3000-\u303f\uff01-\uff65]/u;
    let previousDoc, decorations;
    return ({doc})=>{
      if(doc===previousDoc)return decorations;
      const blocks=[];
      doc.descendants((node,pos)=>{
        if(!node.isTextblock)return;
        if(cjk.test(node.textContent))blocks.push(Decoration.node(pos,pos+node.nodeSize,{'data-cjk-wrap':''}));
        return false;
      });
      previousDoc=doc;
      decorations=DecorationSet.create(doc,blocks);
      return decorations;
    };
  }
  function searchDecorations(query){
    const blocks=new WeakMap();
    let previousDoc,decorations;
    return ({doc})=>{
      if(doc===previousDoc)return decorations;
      previousDoc=doc;
      decorations=DecorationSet.create(doc,imSearchDocumentSpans(doc,query,blocks).map(({from,to})=>
        Decoration.inline(from,to,{class:'im-search-match'})));
      return decorations;
    };
  }
  function create(options={}){
    const phone=navigator.userAgentData?.mobile===true||/\biPhone\b|\biPod\b|Android.*\bMobile\b|Windows Phone/i.test(navigator.userAgent);
    const dom=document.createElement('div'),wrapper=document.createElement('div'),main=document.createElement('div'),toolbar=document.createElement('div');
    wrapper.className='im-rich-field';main.className='im-rich-main';toolbar.className='im-format-toolbar';toolbar.hidden=true;toolbar.setAttribute('role','toolbar');toolbar.setAttribute('aria-label','Text formatting');
    let config={...options},source=String(options.value??'').replace(/\r\n?/g,'\n'),plain=!!options.plain,context=options.context??'',readOnly=!!options.readOnly,disabled=!!options.disabled,destroyed=false,ime=false,lastIME=0,view,focusRunning=false;
    const listPositions=new WeakMap();
    const reorder=taskGrip(dom,()=>view,listPositions,()=>disabled||readOnly||plain?null:context);
    let preferSelectionExtent=false;
    let revealedSpoiler=null;
    const spoilerReveals=options.spoilerReveals, persistentSpoilers=new Set();
    function revealSpoiler(next=null){
      if(next===revealedSpoiler)return;
      if(!persistentSpoilers.has(revealedSpoiler))revealedSpoiler?.removeAttribute('data-revealed');
      revealedSpoiler=next;
      next?.setAttribute('data-revealed','');
    }
    function spoilerBounds(span){
      return [view.posAtDOM(span,0),view.posAtDOM(span,span.childNodes.length)];
    }
    function keepSpoiler(span){
      if(!spoilerReveals){revealSpoiler(span);return;}
      const [from,to]=spoilerBounds(span);
      spoilerReveals.set(from,to);
      persistentSpoilers.add(span);
      span.setAttribute('data-revealed','');
    }
    function restoreSpoilers(prune=false){
      if(!spoilerReveals||!spoilerReveals.size&&!persistentSpoilers.size)return;
      const found=new Set(),previewEnd=readOnly?TextSelection.atEnd(view.state.doc).from:null;
      persistentSpoilers.clear();
      for(const span of dom.querySelectorAll('.im-spoiler-edit')){
        const [from,to]=spoilerBounds(span),savedEnd=spoilerReveals.get(from);
        // A long card can mount a read-only prefix that ends inside this spoiler.
        const keep=savedEnd===to||!prune&&to===previewEnd&&savedEnd>to;
        if(keep){persistentSpoilers.add(span);found.add(from);}
        span.toggleAttribute('data-revealed',keep||span===revealedSpoiler);
      }
      if(prune)for(const from of spoilerReveals.keys())if(!found.has(from))spoilerReveals.delete(from);
    }
    function mapSpoilerReveals(transactions){
      for(const {docChanged,mapping} of transactions){
        if(!docChanged||!spoilerReveals.size)continue;
        const old=[...spoilerReveals];spoilerReveals.clear();
        for(const [from,to] of old){
          const start=mapping.map(from,1),end=mapping.map(to,-1);
          if(start<end)spoilerReveals.set(start,end);
        }
      }
      restoreSpoilers(true);
    }
    function revealSpoilerAtCaret(){
      const {empty,$head}=view.state.selection;
      if(!view.hasFocus()||!empty||!schema.marks.spoiler.isInSet($head.marks())){revealSpoiler();return;}
      const {node}=view.domAtPos($head.pos);
      revealSpoiler((node.nodeType===1?node:node.parentElement)?.closest('.im-spoiler-edit')||null);
    }
    // The live document owns edits. Read and cache the text when a caller
    // needs it, including fields with a synchronous onChange callback.
    function value(){
      if(source===null){
        const {doc}=view.state;
        source=plain?doc.textBetween(0,doc.content.size,'\n','\n'):imMarkdown.serialize(doc);
      }
      return source;
    }
    const formatting=!options.capture,controls=new Map(),headingLevels=new Map(),tableControls=[];let send,floating,currentHeading,currentHeadingLevel=0,tableButton,tableTools,enterKeyActive=false,enterKeyHandled=false,enterModifiers=null,enterPairTimer=0;
    function markEnterHandled(){enterKeyHandled=enterKeyActive;clearTimeout(enterPairTimer);enterPairTimer=setTimeout(()=>{enterKeyHandled=false;},0);}
    function action(label,content,command){
      const b=document.createElement('button');b.type='button';b.className='im-format-action';b.title=label;b.setAttribute('aria-label',label);b.textContent=content;
      b.addEventListener('pointerdown',event=>{if(event.button===0)event.preventDefault();});
      b.addEventListener('click',event=>{event.stopPropagation();if(!disabled&&!readOnly){floating?.preservePosition();command();view.focus();floating?.update();}});return b;
    }
    const toggle=action('Text formatting','Aa',()=>{floating?.toggle();});toggle.classList.add('im-format-toggle');toggle.setAttribute('aria-expanded','false');
    const execute=command=>command(view.state,view.dispatch,view);
    function refresh(){
      dom.dataset.empty=String(view.state.doc.childCount===1&&view.state.doc.firstChild.type===schema.nodes.paragraph&&!view.state.doc.firstChild.content.size);
      const state=view.state,headingLevel=K.headingLevel(state),listKind=K.listKind(state),inTable=!!imMarkdownTables.current(state),hasTable=imMarkdownTables.intersects(state);
      for(const [key,button] of controls){
        let active=false;
        if(key==='strong'||key==='em'||key==='strike'||key==='spoiler')active=K.markActive(state,key);
        else if(key==='quote')active=K.quoteActive(state);
        else if(['bullet','ordered','checklist'].includes(key))active=listKind===key;
        else if(key==='normal')active=K.paragraphActive(state);
        button.setAttribute('aria-pressed',String(active));button.disabled=disabled||readOnly||(hasTable&&['quote','bullet','ordered','checklist'].includes(key));
      }
      revealSpoilerAtCaret();
      for(const [level,button] of headingLevels){button.setAttribute('aria-pressed',String(headingLevel===level));button.disabled=disabled||readOnly||hasTable;}
      if(tableButton)tableButton.disabled=disabled||readOnly||hasTable;
      if(tableTools)tableTools.hidden=!inTable;
      for(const [button,command] of tableControls)button.disabled=disabled||readOnly||!command(state);
      if(currentHeading){
        const nextLevel=headingLevel>2?headingLevel:0;
        if(nextLevel!==currentHeadingLevel){
          currentHeadingLevel=nextLevel;currentHeading.hidden=!nextLevel;currentHeading.textContent=nextLevel?'H'+nextLevel:'';
          currentHeading.title=nextLevel?'Heading '+nextLevel:'Current heading';currentHeading.setAttribute('aria-label',currentHeading.title);
          currentHeading.setAttribute('aria-pressed',String(!!nextLevel));
        }
        currentHeading.disabled=disabled||readOnly;
      }
      const clear=toolbar.querySelector('.im-format-clear');if(clear)clear.disabled=disabled||readOnly||state.selection.empty;
      toggle.disabled=disabled||readOnly;toggle.hidden=plain||!formatting;
      if(send)send.disabled=disabled||readOnly||!imMarkdown.documentHasText(view.state.doc);
      if(plain){toolbar.hidden=true;toggle.setAttribute('aria-expanded','false');}
      floating?.update();
    }
    function editableChanged(){view.setProps({editable:()=>!disabled&&!readOnly,attributes:attrs});for(const b of dom.querySelectorAll('.im-md-check'))b.disabled=disabled||readOnly;refresh();}
    function enter(event){
      if(event.isComposing||event.keyCode===229||ime||view.composing){lastIME=performance.now();return false;}
      if(event.key!=='Enter')return false;
      if(disabled||readOnly)return false;
      if(event.metaKey||event.ctrlKey){execute(K.exitFormat);return true;}
      if(event.shiftKey){
        K.lineBreak(view.state,tr=>view.dispatch(tr.setMeta('im-line-break',true)));
        return true;
      }
      if(!plain&&execute(K.dividerLine))return true;
      if(config.capture&&!K.structural(view.state)){if(!event.repeat)config.onSubmit?.();return true;}
      execute(K.enter);return true;
    }
    const history=imRichDeps.history;
    const documentEdge=(last,extend=false)=>(state,dispatch)=>{const edge=last?TextSelection.atEnd(state.doc).head:TextSelection.atStart(state.doc).head;if(dispatch)dispatch(state.tr.setSelection(TextSelection.create(state.doc,extend?state.selection.anchor:edge,edge)).scrollIntoView());return true;};
    const shortcuts={
      'Alt-F10':()=>floating?.focus()||false,
      'Mod-a':(state,dispatch,currentView)=>{currentView.focus();return C.selectAll(currentView.state,dispatch);},
      'Ctrl-b':C.toggleMark(schema.marks.strong),'Meta-b':C.toggleMark(schema.marks.strong),
      'Ctrl-i':C.toggleMark(schema.marks.em),'Meta-i':C.toggleMark(schema.marks.em),
      'Ctrl-Shift-x':C.toggleMark(schema.marks.strike),'Meta-Shift-x':C.toggleMark(schema.marks.strike),
      'Ctrl-z':history.undo,'Meta-z':history.undo,'Shift-Ctrl-z':history.redo,'Shift-Meta-z':history.redo,'Ctrl-y':history.redo,
      'Tab':C.chainCommands(imMarkdownTables.nextCell(1),imRichDeps.lists.sinkListItem(schema.nodes.list_item)),'Shift-Tab':C.chainCommands(imMarkdownTables.nextCell(-1),imRichDeps.lists.liftListItem(schema.nodes.list_item))
    };
    for(const modifier of ['Ctrl','Meta'])for(const [key,last] of [['Home',false],['End',true]]){shortcuts[modifier+'-'+key]=documentEdge(last);shortcuts['Shift-'+modifier+'-'+key]=documentEdge(last,true);}
    function typingRules(){
      const R=imRichDeps.inputrules;
      const logicalLine=(pattern,command)=>new R.InputRule(pattern,(state,match,start,end)=>{
        if(state.selection.$from.parent.type!==schema.nodes.paragraph||K.ancestor(state,schema.nodes.list_item))return null;
        // The match includes the preceding hard break; leave that boundary intact.
        const tr=state.tr.delete(start+1,end),current=state.apply(tr);
        if(!command(match)(current,next=>{for(const step of next.steps)tr.step(step);tr.setSelection(imRichDeps.state.Selection.fromJSON(tr.doc,next.selection.toJSON()));tr.setStoredMarks(next.storedMarks);}))return null;
        return tr;
      });
      const rules=[
        new R.InputRule(/^(?:---|\*\*\*|___)\s$/,(state,match,start,end)=>{
          if(imMarkdownTables.current(state))return null;
          const tr=state.tr.delete(start,end),current=state.apply(tr);
          if(!K.divider(current,next=>{for(const step of next.steps)tr.step(step);tr.setSelection(imRichDeps.state.Selection.fromJSON(tr.doc,next.selection.toJSON()));tr.setStoredMarks([]);}))return null;
          return tr;
        }),
        logicalLine(/\ufffc[ \t]*[-+*][ \t]$/,()=>K.toggleList('bullet')),
        logicalLine(/\ufffc[ \t]*(\d+)\.[ \t]$/,match=>(state,dispatch)=>K.toggleList('ordered')(state,tr=>{
          const list=K.ancestor({selection:tr.selection},schema.nodes.ordered_list);if(list)tr.setNodeMarkup(list.pos,null,{order:Math.max(1,Number(match[1]))});dispatch(tr);
        })),
        logicalLine(/\ufffc[ \t]*(#{1,6})[ \t]$/,match=>K.heading(match[1].length)),
        logicalLine(/\ufffc[ \t]*>[ \t]$/,()=>K.quoteLine),
        R.wrappingInputRule(/^\s*>\s$/,schema.nodes.blockquote),
        R.wrappingInputRule(/^\s*([-+*])\s$/,schema.nodes.bullet_list),
        R.wrappingInputRule(/^(\d+)\.\s$/,schema.nodes.ordered_list,m=>({order:Number(m[1])})),
        R.textblockTypeInputRule(/^(#{1,6})\s$/,schema.nodes.heading,m=>({level:m[1].length})),
        new R.InputRule(/^\[([ xX])\]\s$/,(state,match,start,end)=>{
          const item=K.ancestor(state,schema.nodes.list_item);if(!item)return null;
          return state.tr.delete(start,end).setNodeMarkup(item.pos,null,{checked:match[1]!==' '});
        })
      ];
      for(const [pattern,marks] of [[/(?<!\*)\*\*\*([^*\n]+)\*\*\*$/,[schema.marks.strong,schema.marks.em]],[/(?<!\*)\*\*([^*]+)\*\*$/,[schema.marks.strong]],[/(?<!\*)\*([^*\n]+)\*$/,[schema.marks.em]],[/(?<![\w_])_([^_\n]+)_$/,[schema.marks.em]],[/~~([^~]+)~~$/,[schema.marks.strike]]])rules.push(new R.InputRule(pattern,(state,match,start,end)=>{
        const tr=state.tr.insertText(match[1],start,end);let active=state.storedMarks||state.selection.$from.marks();
        for(const type of marks){const mark=type.create();tr.addMark(start,start+match[1].length,mark);active=mark.addToSet(active);}return tr.setStoredMarks(active);
      }));
      rules.push(new R.InputRule(/(?<![\\|])\|\|([^|\n]+)\|\|$/,(state,match,start,end)=>{
        if(!match[1].trim())return null;
        const spoiler=schema.marks.spoiler;
        return state.tr.insertText(match[1],start,end).addMark(start,start+match[1].length,spoiler.create()).removeStoredMark(spoiler);
      }));
      return R.inputRules({rules});
    }
    const baseKeys=Object.fromEntries(Object.entries(C.baseKeymap).filter(([key])=>!key.includes('Enter')));
    const parseValue=value=>plain?plainDoc(value):imMarkdown.parse(value);
    function newState(doc,selection){return EditorState.create({schema,doc,selection,plugins:[history.history({depth:100}),...(!plain?[typingRules()]:[]),imRichDeps.keymap.keymap(shortcuts),imRichDeps.keymap.keymap(baseKeys),...(!plain?[imRichDeps.tables.tableEditing(),imMarkdownTables.plugin()]:[])]});}
    function attrs(){return {id:config.id||'',class:(config.className||'')+' im-rich-input',role:'textbox','aria-label':config.label||'Text','aria-multiline':'true','aria-readonly':String(readOnly),'aria-disabled':String(disabled),tabindex:disabled?'-1':'0',...imWritingTextAttributes,enterkeyhint:config.capture?'send':'enter','data-placeholder':config.placeholder||''};}
    function copySelection(v,event){
      const cut=event.type==='cut';
      if(plain||!event.clipboardData||event.defaultPrevented||(cut&&(readOnly||disabled)))return false;
      const {doc,selection:{from,to}}=v.state;
      if(!imMarkdown.copyTaskText(event,imMarkdown.taskClipboardText(doc,from,to)))return false;
      if(cut)v.dispatch(v.state.tr.deleteSelection().scrollIntoView().setMeta('uiEvent','cut'));
      return true;
    }
    view=new EditorView({mount:dom},{state:newState(options.doc??parseValue(source)),attributes:attrs,editable:()=>!disabled&&!readOnly,
      decorations:options.search?searchDecorations(options.search):options.capture?composerWrapping():undefined,
      preferSelectionExtent:()=>preferSelectionExtent,
      dispatchTransaction:transaction=>{
        const before=view.state.doc,result=view.state.applyTransaction(transaction);
        preferSelectionExtent=!!options.preferLineBreakSelectionExtent&&transaction.getMeta('im-line-break')===true;
        try{view.updateState(result.state);}finally{preferSelectionExtent=false;}
        if(spoilerReveals&&before!==result.state.doc)mapSpoilerReveals(result.transactions);
        refresh();
        if(!before.eq(result.state.doc)){
          source=transaction.getMeta('im-paste-source')??null;
          config.onChange?.(value());dom.dispatchEvent(new CustomEvent('im-markdown-change',{bubbles:true}));config.onResize?.();
        }
      },
      handleKeyDown:(v,event)=>{
        if(event.key==='Escape'&&!dom.closest('dialog')&&floating?.dismiss()){event.preventDefault();event.stopPropagation();return true;}
        if((event.key==='End'||event.key==='Home')&&v.state.selection instanceof imRichDeps.state.AllSelection){v.dispatch(v.state.tr.setSelection(event.key==='End'?TextSelection.atEnd(v.state.doc):TextSelection.atStart(v.state.doc)).scrollIntoView());return true;}
        if(event.key!=='Enter'){config.onKeyDown?.(event);if(event.defaultPrevented)return true;}const handled=enter(event);if(handled)markEnterHandled();return handled;
      },
      transformPasted:imMarkdownTables.transformPasted,
      transformPastedHTML:imMarkdownTables.transformHTML,
      handlePaste:(v,event)=>{
        if(plain||disabled||readOnly||event.clipboardData?.getData('text/html'))return false;
        const text=event.clipboardData?.getData('text/plain');if(!text)return false;
        const doc=imMarkdown.parse(text),whole=v.state.selection.from<=TextSelection.atStart(v.state.doc).from&&v.state.selection.to>=TextSelection.atEnd(v.state.doc).to,tr=whole?v.state.tr.replaceWith(0,v.state.doc.content.size,doc.content):v.state.tr.replaceSelection(new imRichDeps.model.Slice(doc.content,0,0));if(whole)tr.setSelection(TextSelection.atEnd(tr.doc));if(tr.doc.eq(doc))tr.setMeta('im-paste-source',text.replace(/\r\n?/g,'\n'));v.dispatch(tr.scrollIntoView());return true;
      },
      handleDOMEvents:{
        copy:copySelection,cut:copySelection,
        keydown:(v,event)=>{if(event.key==='Enter'){enterKeyActive=true;enterKeyHandled=false;enterModifiers={key:'Enter',shiftKey:event.shiftKey,ctrlKey:event.ctrlKey,metaKey:event.metaKey,repeat:event.repeat};}else{enterKeyActive=false;enterKeyHandled=false;}return false;},
        keyup:(v,event)=>{if(event.key==='Enter'){enterKeyActive=false;enterKeyHandled=false;}return false;},
        blur:()=>{revealSpoiler();enterKeyActive=false;enterKeyHandled=false;if(config.capture&&typeof imFlushDraftSaves==='function')imFlushDraftSaves();return false;},
        click:(v,event)=>{const spoiler=event.target.closest('.im-spoiler-edit');if(spoiler&&dom.contains(spoiler)&&v.state.selection.empty)keepSpoiler(spoiler);return false;},
        compositionstart:()=>{ime=true;enterKeyActive=false;enterKeyHandled=false;floating?.update();return false;},compositionend:()=>{ime=false;lastIME=performance.now();return false;},
        beforeinput:(v,event)=>{
          if(!['insertParagraph','insertLineBreak'].includes(event.inputType)||event.isComposing||ime||view.composing||performance.now()-lastIME<40)return false;
          if(disabled||readOnly)return false;
          event.preventDefault();
          // The pinned ProseMirror view schedules an iOS Enter fallback on
          // keydown. We handle beforeinput ourselves, so cancel that fallback
          // before it can run the same command again 200ms later.
          view.input.lastIOSEnter=0;clearTimeout(view.input.lastIOSEnterFallbackTimeout);
          if(enterKeyActive&&enterKeyHandled)return true;
          markEnterHandled();
          enter(enterKeyActive?enterModifiers:{key:'Enter'});return true;
        }
      },
      markViews:{spoiler:()=>{
        const span=document.createElement('span');span.className='im-spoiler-edit';span.setAttribute('data-im-spoiler','');
        return {dom:span,contentDOM:span,ignoreMutation:event=>event.type==='attributes'&&event.target===span};
      }},
      nodeViews:{table:initial=>{const dom=document.createElement('div'),table=document.createElement('table'),contentDOM=document.createElement('tbody');dom.className='im-md-table-wrap';table.append(contentDOM);dom.append(table);const update=node=>{if(node.type!==schema.nodes.table)return false;const width=Math.max(280,node.firstChild.childCount*140)+'px';if(table.style.minWidth!==width)table.style.minWidth=width;return true;};update(initial);return {dom,contentDOM,update,ignoreMutation:m=>m.type==='attributes'&&m.target===table};},list_item:(initial,v,getPos)=>{
        let node=initial,check=null,touch=null,lastTouchCheck=-Infinity;const li=document.createElement('li'),contentDOM=document.createElement('div');contentDOM.className='im-md-item';
        listPositions.set(li,getPos);
        const toggleCheck=focus=>{const pos=getPos();if(!disabled&&!readOnly&&typeof pos==='number'){const focused=v.hasFocus();v.dispatch(v.state.tr.setNodeMarkup(pos,null,{checked:!node.attrs.checked}));if(focus&&(focused||config.focusOnCheck!==false))v.focus();}};
        const click=event=>{
          event.preventDefault();event.stopPropagation();
          if(event.detail>0&&(reorder.suppressClick(check)||performance.now()-lastTouchCheck<500))return;
          toggleCheck(!phone&&event.pointerType!=='touch'&&!event.sourceCapabilities?.firesTouchEvents);
        };
        const touchStart=event=>{const p=event.touches[0];touch=event.touches.length===1?{id:p.identifier,x:p.clientX,y:p.clientY}:null;};
        const touchMove=event=>{const p=event.touches[0];if(!touch||event.touches.length!==1||p.identifier!==touch.id||Math.hypot(p.clientX-touch.x,p.clientY-touch.y)>10)touch=null;};
        const touchEnd=event=>{
          const start=touch;touch=null;const p=Array.from(event.changedTouches).find(p=>p.identifier===start?.id);
          if(!start||event.touches.length||!p||Math.hypot(p.clientX-start.x,p.clientY-start.y)>10)return;
          // Safari can focus the containing contenteditable from a touch's
          // synthetic mouse events even after pointerdown was cancelled.
          // Cancel that default only for a tap; swipes retain native scrolling.
          event.preventDefault();lastTouchCheck=performance.now();toggleCheck(false);
        };
        const update=next=>{
          if(next.type!==schema.nodes.list_item)return false;node=next;
          const task=node.attrs.checked!==null;li.toggleAttribute('data-task',task);
          if(!task){
            delete li.dataset.checked;reorder.cancel(li);check?.remove();check=null;
            return true;
          }
          if(!check){check=document.createElement('button');check.type='button';check.className='im-md-check';check.contentEditable='false';check.setAttribute('role','checkbox');check.addEventListener('pointerdown',event=>event.preventDefault());check.addEventListener('touchstart',touchStart,{passive:true});check.addEventListener('touchmove',touchMove,{passive:true});check.addEventListener('touchend',touchEnd,{passive:false});check.addEventListener('touchcancel',()=>{touch=null;},{passive:true});check.addEventListener('click',click);li.prepend(check);}
          li.dataset.checked=String(node.attrs.checked);check.disabled=disabled||readOnly;check.setAttribute('aria-checked',String(node.attrs.checked));check.setAttribute('aria-label',node.attrs.checked?'Mark item incomplete':'Mark item complete');check.textContent=node.attrs.checked?'✓':'';return true;
        };
        li.append(contentDOM);update(node);
        const control=node=>!!check?.contains(node);
        return {dom:li,contentDOM,update,stopEvent:event=>control(event.target),
          ignoreMutation:m=>control(m.target)||(m.type==='attributes'&&m.target===li&&['data-task-dragging','data-task-drop'].includes(m.attributeName)),
          destroy:()=>{reorder.cancel(li);check?.removeEventListener('click',click);}};
      }}
    });
    live++;
    const nativeFocus=dom.focus.bind(dom);dom.focus=opts=>{nativeFocus(opts);if(!focusRunning){focusRunning=true;try{view.focus();}finally{focusRunning=false;}}};
    function setValue(value,reset=false){
      value=String(value??'').replace(/\r\n?/g,'\n');if(!reset&&value===source)return;
      source=value;const parsed=parseValue(value);
      if(reset||!parsed.eq(view.state.doc)){view.updateState(newState(parsed));restoreSpoilers();}refresh();
    }
    function completePreview(doc,value,atEnd){
      const selection=atEnd?TextSelection.atEnd(doc):Selection.fromJSON(doc,view.state.selection.toJSON());
      source=value.replace(/\r\n?/g,'\n');
      readOnly=false;
      // Retained prefix checkboxes become editable. Newly mounted ones already
      // see the new mode. Install the final document and caret in one update.
      for(const checkbox of dom.querySelectorAll('.im-md-check'))checkbox.disabled=disabled;
      view.setProps({state:newState(doc,selection),attributes:attrs});
      restoreSpoilers();
      refresh();
    }
    const start=()=>TextSelection.atStart(view.state.doc).from,end=()=>TextSelection.atEnd(view.state.doc).to;
    const offset=pos=>pos===end()?value().length:pos===start()?0:Math.max(0,pos-1);
    function position(offset){return offset<=0?start():offset>=value().length?end():Math.min(end(),Math.max(start(),offset+1));}
    Object.defineProperties(dom,{
      value:{get:value,set:value=>setValue(value)},
      readOnly:{get:()=>readOnly,set:value=>{if(readOnly!==!!value){readOnly=!!value;editableChanged();}}},
      disabled:{get:()=>disabled,set:value=>{if(disabled!==!!value){disabled=!!value;editableChanged();}}},
      placeholder:{get:()=>config.placeholder||'',set:value=>{if(config.placeholder!==String(value)){config.placeholder=String(value);view.setProps({attributes:attrs});}}},
      selectionStart:{get:()=>view.state.selection instanceof imRichDeps.state.AllSelection?0:offset(view.state.selection.from)},selectionEnd:{get:()=>view.state.selection instanceof imRichDeps.state.AllSelection?value().length:offset(view.state.selection.to)},
      selectionDirection:{get:()=>view.state.selection.anchor>view.state.selection.head?'backward':'forward'}
    });
    dom.setSelectionRange=(from,to,direction)=>{const a=position(from),b=position(to);view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,direction==='backward'?b:a,direction==='backward'?a:b)));};
    dom.select=()=>view.dispatch(view.state.tr.setSelection(new imRichDeps.state.AllSelection(view.state.doc)));
    function icon(button,name){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.8');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('aria-hidden','true');svg.innerHTML=imUiIcons[name];button.replaceChildren(svg);return button;}
    function add(key,label,text,command){const b=icon(action(label,text,()=>execute(command)),{strong:'formatBold',em:'formatItalic',strike:'formatStrike',spoiler:'formatSpoiler',quote:'formatQuote',bullet:'formatBullet',ordered:'formatNumber',checklist:'formatChecklist'}[key]);controls.set(key,b);toolbar.append(b);return b;}
    {
      add('strong','Bold','B',C.toggleMark(schema.marks.strong)).classList.add('im-format-bold');
      add('em','Italic','I',C.toggleMark(schema.marks.em));
      add('quote','Quotation block','❞',K.quote);
      add('strike','Strikethrough','S',C.toggleMark(schema.marks.strike)).classList.add('im-format-strike');
      add('spoiler','Spoiler','•••',C.toggleMark(schema.marks.spoiler));
      add('bullet','Bullet list','•',K.toggleList('bullet'));
      add('ordered','Numbered list','1.',K.toggleList('ordered'));
      add('checklist','Checklist','☑',K.toggleList('checklist'));
      const styles=document.createElement('div');styles.className='im-format-text-styles';
      for(const level of [1,2]){const choice=action('Heading '+level,'H'+level,()=>execute(K.heading(level)));headingLevels.set(level,choice);styles.append(choice);}
      currentHeading=action('Current heading','',()=>{if(currentHeadingLevel)execute(K.heading(currentHeadingLevel));});currentHeading.hidden=true;currentHeading.setAttribute('aria-pressed','false');styles.append(currentHeading);
      const ordinary=action('Normal text','Aa',()=>execute(K.normal));controls.set('normal',ordinary);styles.append(ordinary);toolbar.append(styles);
      const clear=icon(action('Clear Formatting','',()=>execute(K.clearFormatting)),'formatClear');clear.classList.add('im-format-clear');toolbar.append(clear);
      toolbar.append(icon(action('Insert divider','',()=>execute(K.divider)),'formatDivider'));
      tableButton=icon(action('Insert table','',()=>execute(imMarkdownTables.insert)),'formatTable');toolbar.append(tableButton);
      tableTools=document.createElement('div');tableTools.className='im-format-table-tools';
      for(const [label,name,command] of [['Add row below','tableRowAdd',imRichDeps.tables.addRowAfter],['Add column right','tableColumnAdd',imRichDeps.tables.addColumnAfter],['Delete row','tableRowDelete',imRichDeps.tables.deleteRow],['Delete column','tableColumnDelete',imRichDeps.tables.deleteColumn],['Delete table','tableDelete',imRichDeps.tables.deleteTable]]){
        const b=icon(action(label,'',()=>execute(command)),name);tableControls.push([b,command]);tableTools.append(b);
      }toolbar.append(tableTools);
      icon(toggle,'formatText');
      if(formatting)main.append(toggle);
    }
    main.append(dom);
    if(options.sendButton){send=action('Send','↑',()=>config.onSubmit?.());send.classList.add('im-rich-send');main.append(send);}
    wrapper.append(main);if(formatting)wrapper.append(toolbar);floating=imSelectionFormatting({dom,toolbar,toggle,view,manual:formatting,canFormat:()=>!plain&&!disabled&&!readOnly&&!ime&&!view.composing});refresh();
    restoreSpoilers();
    const controller={dom,wrapper,toggle,toolbar,view,completePreview,
      setContext:(key,value,plainMode=false)=>{const reset=key!==context||plain!==plainMode;if(reset){enterKeyActive=false;enterKeyHandled=false;floating?.reset();}context=key;plain=plainMode;setValue(value,reset);},
      configure:next=>{const before=JSON.stringify(attrs());config={...config,...next};if(next.disabled!==undefined)disabled=!!next.disabled;if(next.readOnly!==undefined)readOnly=!!next.readOnly;if(JSON.stringify(attrs())!==before)editableChanged();else refresh();},
      insertText:text=>{view.dispatch(view.state.tr.insertText(text).scrollIntoView());view.focus();},
      appendText:text=>{const selection=TextSelection.atEnd(view.state.doc),marks=view.state.storedMarks||selection.$from.marks();view.dispatch(view.state.tr.setSelection(selection).setStoredMarks(marks).insertText(text).scrollIntoView());view.focus();},
      backspaceAtEnd:()=>{view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));const state=view.state,from=state.selection.from,before=state.selection.$from.nodeBefore;if(state.selection.$from.parentOffset){const last=before?.isText?Array.from(before.text).at(-1):'';view.dispatch(state.tr.delete(from-(last?.length||1),from).scrollIntoView());}else C.joinBackward(state,view.dispatch,view);view.focus();},
      destroy:()=>{if(destroyed)return;destroyed=true;clearTimeout(enterPairTimer);floating?.destroy();view.destroy();live--;wrapper.remove();toolbar.remove();toggle.remove();},
      value,
      hasText:text=>text===source?imMarkdown.documentHasText(view.state.doc):imMarkdown.hasText(text),
      get plain(){return plain;}
    };dom.imRich=controller;return controller;
  }
  return {create,stats:()=>({live})};
})();
