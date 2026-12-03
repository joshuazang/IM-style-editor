/* Size visual content directly: expanding to auto would clamp scrollTop during IME. */
function imResizeVisualComposer(input){
  if(!input)return;
  const style=getComputedStyle(input),limit=parseFloat(style.lineHeight)*3.5+20;
  const last=input.lastElementChild,natural=last?last.offsetTop+last.offsetHeight+parseFloat(style.paddingBottom):parseFloat(style.lineHeight)+20;
  const height=Math.max(parseFloat(style.minHeight)||0,Math.min(natural,limit));
  if(input.style.height!==`${height}px`)input.style.height=`${height}px`;
  const overflow=natural>limit?'auto':'hidden';if(input.style.overflowY!==overflow)input.style.overflowY=overflow;
}
/* Created after the React prefix; props are shared with Mosaic's DOM fields. */
function ImParagraphSpacingSetting({settings,disabled,change}){
  const host=dt.useRef(null),control=dt.useRef(null),latest=dt.useRef(change);latest.current=change;
  dt.useLayoutEffect(()=>{const item=imParagraphSpacing.control(settings,value=>latest.current({paragraphSpacing:value}));control.current=item;host.current.append(item.dom);return()=>{item.dom.remove();control.current=null;};},[]);
  dt.useLayoutEffect(()=>control.current?.update(settings,disabled),[settings,disabled]);
  return x.jsx('div',{ref:host,style:{width:'100%'}});
}
const ImVisualField=dt.forwardRef((props,ref)=>{
  const host=dt.useRef(null),field=dt.useRef(null),latest=dt.useRef(props),pending=dt.useRef(new Set()),context=dt.useRef(null);latest.current=props;
  dt.useLayoutEffect(()=>{
    const control=imRichField.create({id:props.id,capture:true,
      onChange:value=>{pending.current.add(value);latest.current.onChange?.({target:control.dom});},
      onSubmit:()=>latest.current.onRichSubmit?.(),
      onKeyDown:event=>latest.current.onKeyDown?.(event),
      onResize:()=>latest.current.onRichResize?.()});
    field.current=control;host.current.append(control.wrapper);
    if(typeof ref==='function')ref(control.dom);else if(ref)ref.current=control.dom;
    return()=>{if(typeof ref==='function')ref(null);else if(ref)ref.current=null;field.current=null;control.destroy();};
  },[]);
  dt.useLayoutEffect(()=>{
    const control=field.current;if(!control)return;
    control.configure({disabled:props.disabled,label:props['aria-label'],placeholder:props.placeholder});
    const key=props.richContext||'',value=props.value||'';
    if(context.current!==key){context.current=key;pending.current.clear();control.setContext(key,value,!!props.richPlain);}
    else if(value===control.value()){pending.current.clear();}
    else if(!pending.current.has(value)){pending.current.clear();control.setContext(key,value,!!props.richPlain);}
    latest.current.onRichResize?.();
  });
  return x.jsx('div',{ref:host,className:'im-rich-react'});
});
const ImPrivateTextarea=dt.forwardRef((props,ref)=>props.id==='append-text'?x.jsx(ImVisualField,{...props,ref}):x.jsx('textarea',{...props,...imPrivateTextProps,ref}));
const ImPrivateInput=dt.forwardRef((props,ref)=>x.jsx('input',{...props,...imPrivateTextProps,ref}));
function imSearchChildren(text,query){
  const spans=imSearchSpans(text,query);
  return spans.length?imSearchTextParts(text,spans).map((part,index)=>part.match?
    x.jsx('mark',{className:'im-search-match',children:part.text},index):part.text):text;
}
const ImMarkdownMessage=dt.memo(function({message,onCheck,selecting,noteId,search}){
  const node=dt.useRef(null),callback=dt.useRef(onCheck);callback.current=onCheck;
  const spoilerReveals=dt.useMemo(()=>new Map(),[message.text,noteId]);
  dt.useLayoutEffect(()=>{imMarkdown.render(node.current,imMarkdown.message(message).doc,index=>callback.current?.(index),{search,spoilerReveals});},[message.text,search,spoilerReveals]);
  return x.jsx('div',{ref:node,className:'message-body im-rich-display','data-selecting':selecting?'true':undefined});
});
