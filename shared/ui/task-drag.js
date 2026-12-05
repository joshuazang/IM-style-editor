/* Move a Markdown task as one node, including its checked state and children. */
function imTaskDrag(root,getView,positions,editingContext){
  const document=root.ownerDocument,window=document.defaultView;
  const {bullet_list,ordered_list,list_item,blockquote,hard_break}=imMarkdown.schema.nodes;
  const {TextSelection}=imRichDeps.state;
  const blockSelector='p,h1,h2,h3,h4,h5,h6,hr';
  let drag=null,hovered=null,gripPress=null,frame=0;

  function showGrip(next=null){
    if(next===hovered)return;
    hovered?.removeAttribute('data-task-grip');
    hovered=next;
    hovered?.setAttribute('data-task-grip','');
  }

  function cancel(invalidatedItem){
    if(!invalidatedItem||hovered?.parentElement===invalidatedItem)showGrip();
    if(!drag||(invalidatedItem&&invalidatedItem!==drag.item))return;
    const {id,handle,item,marker,scroll}=drag;
    drag=null;
    window.cancelAnimationFrame(frame);
    frame=0;
    marker?.remove();
    delete item.dataset.taskDragging;
    scroll.removeEventListener('scroll',schedule);
    document.removeEventListener('keydown',escape,true);
    if(handle.hasPointerCapture(id))handle.releasePointerCapture(id);
  }

  function escape(event){
    if(event.key!=='Escape')return;
    event.preventDefault();
    event.stopImmediatePropagation();
    cancel();
  }

  function scrollParent(){
    for(let node=root;node&&node!==document.body;node=node.parentElement){
      if(node.scrollHeight>node.clientHeight+1&&/^(auto|scroll|overlay)$/.test(window.getComputedStyle(node).overflowY))return node;
    }
    return root;
  }

  function beforeNode(view,element){
    const parent=element.parentNode;
    return view.posAtDOM(parent,Array.prototype.indexOf.call(parent.childNodes,element));
  }

  const isTask=node=>node?.type===list_item&&node.attrs.checked!==null;

  function joinAtChecklistEdge(view,target){
    if(!target||target.kind==='line')return target;
    const $at=view.state.doc.resolve(target.pos);
    // A margin beside a checklist and the edge row itself share one drop point.
    // An intervening paragraph remains a separate boundary in the document.
    for(const after of [target.after,!target.after]){
      const list=after?$at.nodeBefore:$at.nodeAfter;
      const item=after?list?.lastChild:list?.firstChild;
      if(!isTask(item))continue;
      const pos=target.pos+(after?-1:1);
      const row=view.nodeDOM(after?pos-item.nodeSize:pos);
      if(row?.nodeType!==1)continue;
      const bounds=row.getBoundingClientRect();
      return {pos,after,y:after?bounds.bottom:bounds.top,bounds};
    }
    return target;
  }

  function liftNestedDrop(view,target,y){
    if(!target)return null;
    const doc=view.state.doc,$at=doc.resolve(target.pos),$source=doc.resolve(drag.from);
    if($at.sameParent($source))return target;
    // A drag can rearrange existing siblings, but cannot indent a task.
    let rowDepth=0,sameList=false;
    for(let depth=$at.depth;depth>0;depth--){
      if($at.node(depth).type!==list_item)continue;
      rowDepth=depth;
      sameList=$at.start(depth-1)===$source.start();
      if(sameList)break;
    }
    if(!rowDepth)return target;
    const row=view.nodeDOM($at.before(rowDepth));
    if(row?.nodeType!==1)return null;
    const bounds=row.getBoundingClientRect(),after=y>=(bounds.top+bounds.bottom)/2;
    return {pos:after?$at.after(rowDepth):$at.before(rowDepth),after,y:after?bounds.bottom:bounds.top,bounds,sameList};
  }

  function removal(doc,from,task){
    let $at=doc.resolve(from),start=from,end=from+task.nodeSize;
    // Removing the last item also removes its empty list and any empty quotes.
    while($at.depth&&$at.parent.childCount===1&&($at.pos===from||$at.parent.type===blockquote)){
      start=$at.before();
      end=$at.after();
      $at=doc.resolve(start);
    }
    return {start,end};
  }

  function moveTask(view,target,{from,task,remove}){
    if(!target||target.pos>=remove.start&&target.pos<=remove.end)return;
    const state=view.state,tr=state.tr.delete(remove.start,remove.end);
    let pos=tr.mapping.map(target.pos),content=bullet_list.create(null,task),indent=1;
    const $at=tr.doc.resolve(pos);
    const joinsOrderedChecklist=$at.parent.type===ordered_list&&(target.sameList||
      (!$at.nodeBefore&&isTask($at.nodeAfter))||(!$at.nodeAfter&&isTask($at.nodeBefore)));
    if(target.kind==='line'){
      if(tr.doc.nodeAt(pos)?.type===hard_break)tr.delete(pos,pos+1);
      tr.split(pos);
      pos++;
    }else if($at.parent.type===bullet_list||joinsOrderedChecklist){
      content=task;
      indent=0;
    }else if($at.parent.type===ordered_list){
      // Leave every existing number in place when a checklist interrupts it.
      const index=$at.index();
      if(index===0)pos=$at.before();
      else if(index===$at.parent.childCount)pos=$at.after();
      else{
        tr.split(pos,1,[{type:ordered_list,attrs:{order:$at.parent.attrs.order+index}}]);
        pos++;
      }
    }
    const taskPos=pos+indent;
    tr.insert(pos,content);
    const {selection}=state;
    if(selection instanceof TextSelection&&selection.from>from&&selection.to<from+task.nodeSize){
      tr.setSelection(TextSelection.create(tr.doc,taskPos+selection.anchor-from,taskPos+selection.head-from));
      tr.setStoredMarks(state.storedMarks);
    }
    view.dispatch(imRichDeps.history.closeHistory(tr));
  }

  function textTarget(view,pos,node,x,y,bounds){
    const start=pos+1,end=start+node.content.size;
    // Hit test both ends of this displayed line, including a wrapped paragraph.
    const left=view.posAtCoords({left:bounds.left+1,top:y})?.pos;
    const right=view.posAtCoords({left:bounds.right-1,top:y})?.pos;
    const head=Math.min(left??start,right??end),tail=Math.max(left??start,right??end);
    const first=Math.max(start,Math.min(end,head)),last=Math.max(first,Math.min(end,tail));
    const caret=view.posAtCoords({left:x,top:y})?.pos;
    const line=view.coordsAtPos(Math.max(first,Math.min(last,caret??first)),1);
    const after=y>=(line.top+line.bottom)/2;
    let cut=after?last:first;
    if(!after&&cut>start&&view.state.doc.resolve(cut).nodeBefore?.type===hard_break)cut--;
    if(cut>start&&cut<end&&view.state.doc.resolve(cut).parent===node){
      return {kind:'line',pos:cut,after,y:after?line.bottom:line.top,bounds};
    }
    return {pos:after?pos+node.nodeSize:pos,after,y:after?bounds.bottom:bounds.top,bounds};
  }

  function targetAt(view,x,y){
    const hit=document.elementFromPoint(x,y);
    if(!hit||!root.contains(hit))return null;
    let element=hit.closest('.im-md-table-wrap')||hit.closest('li')||hit.closest(blockSelector);
    if(!root.contains(element)){
      const nearest=view.posAtCoords({left:x,top:y});
      if(!nearest)return null;
      const $at=view.state.doc.resolve(nearest.pos);
      const node=$at.nodeAfter||$at.nodeBefore;
      const pos=$at.nodeAfter?nearest.pos:nearest.pos-(node?.nodeSize??0);
      element=view.nodeDOM($at.depth&&$at.parent.isTextblock?$at.before():pos);
      if(element?.nodeType!==1||!root.contains(element))return null;
    }
    if(drag.item.contains(element))return null;
    const pos=positions.get(element)?.()??beforeNode(view,element),node=view.state.doc.nodeAt(pos);
    if(!node)return null;
    const bounds=element.getBoundingClientRect();
    if(node.isTextblock&&bounds.height>0&&y>bounds.top&&y<bounds.bottom){
      return textTarget(view,pos,node,x,y,bounds);
    }
    const after=y>=(bounds.top+bounds.bottom)/2;
    return {pos:after?pos+node.nodeSize:pos,after,y:after?bounds.bottom:bounds.top,bounds,
      sameList:node.type===list_item&&element.parentElement===drag.item.parentElement};
  }

  function clip(rect){return {left:Math.max(0,rect.left),right:Math.min(window.innerWidth,rect.right),
    top:Math.max(0,rect.top),bottom:Math.min(window.innerHeight,rect.bottom)};}

  function aim(){
    const {marker,scroll,x,y,remove}=drag;
    const box=clip(scroll.getBoundingClientRect());
    let target=null;
    if(x>=box.left&&x<box.right&&y>=box.top&&y<box.bottom){
      const view=getView();
      target=liftNestedDrop(view,joinAtChecklistEdge(view,targetAt(view,x,y)),y);
      if(target&&target.pos>=remove.start&&target.pos<=remove.end)target=null;
    }
    drag.target=target;
    marker.hidden=!target;
    if(!target)return;
    const left=Math.max(box.left,target.bounds.left),right=Math.min(box.right,target.bounds.right);
    let top=Math.max(box.top,Math.min(box.bottom-2,target.y-1));
    let markerLeft=left,width=right-left;
    const layer=marker.parentElement;
    if(layer!==document.body&&window.getComputedStyle(layer).transform!=='none'){
      const rect=layer.getBoundingClientRect(),scaleX=rect.width/layer.offsetWidth,scaleY=rect.height/layer.offsetHeight;
      markerLeft=(left-rect.left)/scaleX-layer.clientLeft;
      top=(top-rect.top)/scaleY-layer.clientTop;
      width/=scaleX;
    }
    marker.dataset.side=target.after?'after':'before';
    Object.assign(marker.style,{left:markerLeft+'px',top:top+'px',width:Math.max(0,width)+'px'});
  }

  function scrollByEdge(time){
    const {scroll,x,y}=drag,{top,bottom,left,right}=clip(scroll.getBoundingClientRect());
    const edge=Math.min(22,(bottom-top)/3);
    const near=x>=left&&x<right&&y>=top-24&&y<=bottom+24;
    const pressure=!near?0:y<top+edge?y-(top+edge):Math.max(0,y-(bottom-edge));
    const direction=Math.sign(pressure);
    if(direction!==drag.edgeDirection){drag.edgeDirection=direction;drag.edgeSince=time;}
    if(!direction)return false;
    // A brief pass over the edge must still drop on the row under the pointer.
    if(time-drag.edgeSince<180)return true;
    const before=scroll.scrollTop;
    scroll.scrollTop+=direction*Math.min(23,Math.max(1,Math.abs(pressure)*.9));
    return scroll.scrollTop!==before;
  }

  const current=()=>editingContext()===drag.context&&getView().state.doc===drag.doc;
  function schedule(){
    if(frame)return;
    frame=window.requestAnimationFrame(time=>{
      frame=0;
      if(!drag?.marker)return;
      if(!current()){cancel();return;}
      const scrolling=scrollByEdge(time);
      aim();
      if(scrolling)schedule();
    });
  }

  function gripAt(event){
    if(event.pointerType==='touch'||editingContext()===null)return null;
    const check=event.target.closest('.im-md-check');
    if(!check||check.disabled||!root.contains(check))return null;
    const bounds=check.getBoundingClientRect(),offset=event.clientX-bounds.left;
    return offset>=0&&offset<bounds.width*(12/44)?check:null;
  }

  root.addEventListener('pointerdown',event=>{
    gripPress=null;
    const handle=gripAt(event);
    if(!handle||event.button!==0||!event.isPrimary)return;
    const item=handle.parentElement,from=positions.get(item)?.(),{doc}=getView().state;
    if(typeof from!=='number')return;
    const task=doc.nodeAt(from);
    if(!isTask(task))return;
    event.preventDefault();
    cancel();
    showGrip(handle);
    gripPress=handle;
    drag={handle,item,from,task,remove:removal(doc,from,task),doc,context:editingContext(),
      id:event.pointerId,x:event.clientX,y:event.clientY,scroll:scrollParent(),marker:null,target:null};
    handle.setPointerCapture(event.pointerId);
  });
  root.addEventListener('pointermove',event=>{
    if(!drag){showGrip(gripAt(event));return;}
    if(drag.id!==event.pointerId)return;
    if(!current()){cancel();return;}
    if(!drag.marker){
      if(Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<6)return;
      const marker=document.createElement('div');
      marker.className='im-task-drop-preview';
      marker.setAttribute('aria-hidden','true');
      marker.hidden=true;
      (root.closest('dialog')||document.body).append(marker);
      drag.marker=marker;
      drag.item.dataset.taskDragging='';
      drag.scroll.addEventListener('scroll',schedule,{passive:true});
      document.addEventListener('keydown',escape,true);
    }
    drag.x=event.clientX;
    drag.y=event.clientY;
    schedule();
  });
  root.addEventListener('pointerup',event=>{
    if(drag?.id!==event.pointerId)return;
    if(drag.marker&&current()){
      drag.x=event.clientX;
      drag.y=event.clientY;
      aim();
    }else drag.target=null;
    const drop=drag;
    cancel();
    moveTask(getView(),drop.target,drop);
  });
  const lost=event=>{if(drag?.id===event.pointerId)cancel();};
  root.addEventListener('pointercancel',lost);
  root.addEventListener('lostpointercapture',lost);
  root.addEventListener('pointerleave',()=>{if(!drag)showGrip();});
  return {cancel,suppressClick:check=>check===gripPress};
}
