"""Cover workflow replacements, card word counts and copy modes in the packaged editors."""
import json
import os
from pathlib import Path
import subprocess

from playwright.sync_api import expect, sync_playwright
from browser_engine import chromium_options, fill_field

BASE = os.environ['IM_STYLE_EDITOR_BASE_URL']
HOST = Path('tests/mosaic-host.html').read_text()
BODY = '你好，世界！ **Well-known** don’t 12.5.\n\n---\n\n- [ ] One item'
CODEC = '''const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const format=vm.runInNewContext(fs.readFileSync('shared/core/note-format.js','utf8')+';imFormat',{crypto,btoa});
const input=JSON.parse(fs.readFileSync(0,'utf8'));'''


def codec(script, value):
    return json.loads(subprocess.run(['node','-e',CODEC+script],input=json.dumps(value),
                                     text=True,check=True,capture_output=True).stdout)


NOTE = codec('''
const first={id:format.newId(),text:input,title:'标题 English',createdAt:'2024-05-04T11:00:00.000Z',
  reactions:['⭐'],copied:true,exported:true,lastEditedAt:'2024-07-04T11:00Z',
  forwarding:{sourceMessageId:'source',sourceNoteId:'other',forwardedAt:'2024-06-01T11:00:00Z'}};
const second={id:format.newId(),text:'Second original',createdAt:'2024-06-05T12:00:00.000Z',reactions:[]};
first.replyTo={id:second.id,noteId:'a',text:second.text};
const records=[first,second];
console.log(JSON.stringify({records,note:{uuid:'a',content_type:'Note',content:{text:format.portable(records,{pinnedMessageIds:[first.id]},'Unsent text')}}}));
''', BODY)


def paste(field, plain, html):
    field.evaluate('''(node,[plain,html])=>{
        const data=new DataTransfer();
        if(plain!==null)data.setData('text/plain',plain);
        data.setData('text/html',html);
        node.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
    }''', [plain, html])


def select_text(field, value):
    field.evaluate('''(node,value)=>{
        const view=node.imRich.view,{doc,selection}=view.state;
        let from;
        doc.descendants((child,pos)=>{
            if(child.isText&&child.text.includes(value))from=pos+child.text.indexOf(value);
        });
        if(from===undefined)throw new Error('Text missing: '+value);
        node.focus();
        view.dispatch(view.state.tr.setSelection(selection.constructor.create(doc,from,from+value.length)));
    }''', value)


def check_copy(page,e,mosaic):
    first,second = NOTE['records']
    def row(record):
        key = 'data-id' if mosaic else 'data-message-id'
        return e.locator(f'[{key}="{record["id"]}"]')

    root = e.locator('body')
    root.evaluate('''()=>{
        window.testCopies=[];
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>testCopies.push(text)},configurable:true});
    }''')
    copies = lambda:root.evaluate('()=>testCopies')
    def menu(action):
        row(first).click(button='right')
        e.get_by_role('menuitem',name=action,exact=True).click()

    menu('Copy')
    if mosaic:
        expect(e.locator('dialog')).to_be_hidden()
    else:
        expect(e.get_by_role('dialog')).to_have_count(0)
    assert copies() == [BODY]
    menu('Duplicate')
    page.wait_for_function('text=>notes.a.content.text.split(text).length===3',arg=BODY)
    saved = codec('console.log(JSON.stringify(format.inspect(input)));',page.evaluate('notes.a.content.text'))
    copy = saved['messages'][-1]
    assert set(copy) == {'id','text','createdAt','reactions'}, copy
    assert copy['text']==BODY and copy['reactions']==[] and copy['id'] not in [first['id'],second['id']]
    assert copy['createdAt']>second['createdAt'] and saved['draft']=='Unsent text'
    assert saved['settings']['pinnedMessageIds']==[first['id']]

    menu('Select')
    row(second).click()
    control = e.get_by_role('button',name='Copy selected' if mosaic else 'Copy',exact=True)
    dialog = e.get_by_role('dialog',name='Copy selected',exact=True)
    for choice in ['Cancel','Copy original text','Copy with timestamps']:
        control.click()
        expect(dialog).to_be_visible()
        dialog.get_by_role('button',name=choice,exact=True).click()
        expect(dialog).not_to_be_visible()
    assert copies()==[BODY,BODY+'\n\n'+second['text'],first['createdAt']+'\n'+BODY+'\n\n'+second['createdAt']+'\n'+second['text']]
    e.get_by_role('button',name='Cancel selection' if mosaic else 'Cancel',exact=True).click()
    return row(first)


def check_editing(context,page,e,row,mosaic):
    if mosaic:
        row.locator('.card-body').click(position={'x':10,'y':8})
        field = e.get_by_role('textbox',name='Card body',exact=True)
        count=e.locator('.card-word-count')
        expect(count).to_have_text('12 words')
    else:
        row.click(button='right')
        e.get_by_role('menuitem',name='Edit',exact=True).click()
        field=e.get_by_role('textbox',name='Edit message',exact=True)
    expect(field).to_be_editable()
    expect(field.locator('hr')).to_have_css('border-top-width','2px')

    select_text(field,'One item')
    cdp=context.new_cdp_session(page)
    cdp.send('Input.insertText',{'text':'**New**'})
    expect(field.locator('li strong')).to_have_text('New')
    expect(field.locator('li')).to_have_count(1)
    if mosaic:
        expect(count).to_have_text('11 words')
        e.get_by_role('button',name='Card options',exact=True).click()
        e.get_by_role('menuitem',name='Edit title',exact=True).click()
        e.get_by_role('textbox',name='Card title',exact=True).fill('标题 English Extra')
        expect(count).to_have_text('12 words')

    fill_field(field,'Before old text after')
    select_text(field,'old text')
    paste(field,'**raw**','<p><span>**raw**</span></p>')
    expect(field.locator('p')).to_have_text('Before raw after')
    expect(field.locator('strong')).to_have_text('raw')
    field.press('Control+z')
    expect(field.locator('p')).to_have_text('Before old text after')
    select_text(field,'old text')
    paste(field,None,'<div>**HTML only**</div>')
    expect(field.locator('strong')).to_have_text('HTML only')
    select_text(field,'HTML only')
    field.evaluate("node=>node.ownerDocument.execCommand('insertText',false,'**Scripted**')")
    expect(field.locator('strong').filter(has_text='Scripted')).to_have_text('Scripted')
    fill_field(field,'Before old text after')
    select_text(field,'old text')
    cdp.send('Input.insertText',{'text':'## Hotkey heading\n\n- **Hotkey item**'})
    expect(field.locator('h2')).to_have_text('Hotkey heading')
    expect(field.locator('li strong')).to_have_text('Hotkey item')
    expect(field.locator('p').first).to_have_text('Before')
    expect(field.locator('p').last).to_have_text('after')
    field.press('Control+a')
    paste(field,'Rich text','<p><em>Rich text</em></p>')
    expect(field.locator('em')).to_have_text('Rich text')
    field.press('Control+a')
    paste(field,'## Heading\n\n- **List item**','<div>## Heading</div><div><br></div><div>- **List item**</div>')
    expect(field.locator('h2')).to_have_text('Heading')
    expect(field.locator('li strong')).to_have_text('List item')

    fill_field(field,'字'*200)
    width=field.evaluate('''node=>{
        const text=node.querySelector('p').firstChild,r=new Range();
        r.setStart(text,0);r.setEnd(text,1);
        const first=r.getBoundingClientRect().top;
        for(let i=1;i<text.length;i++){
            r.setStart(text,i);r.setEnd(text,i+1);
            if(r.getBoundingClientRect().top!==first)return i;
        }
        return text.length;
    }''')
    fill_field(field,'字'*(width*2))
    field.press('Control+End')
    glyph = '''(node,index)=>{
        const line=node.querySelector('p'),walker=document.createTreeWalker(line,NodeFilter.SHOW_TEXT);
        for(let text=walker.nextNode();text;text=walker.nextNode()){
            if(index>=text.length){index-=text.length;continue;}
            const r=new Range();r.setStart(text,index);r.setEnd(text,index+1);
            const box=r.getBoundingClientRect();
            return [box.x,box.top-line.getBoundingClientRect().top,node.clientWidth,node.scrollLeft];
        }
    }'''
    offset=width*2-1
    original = field.evaluate(glyph,offset)
    expect(field.locator('[data-cjk-wrap]')).to_have_count(1)
    cdp.send('Input.insertText',{'text':'。'})
    assert field.evaluate(glyph,offset) == original
    assert field.evaluate(glyph,offset+1)[1] > original[1]
    field.press('Backspace')
    for pinyin in ['zhong','zhongwenshuruwenben'*4,'zhongwen']:
        cdp.send('Input.imeSetComposition',{'text':pinyin,'selectionStart':len(pinyin),'selectionEnd':len(pinyin)})
        assert field.evaluate(glyph,offset) == original
    cdp.send('Input.insertText',{'text':'中文。'})
    assert field.evaluate(glyph,offset) == original
    cdp.detach()


with sync_playwright() as playwright:
    browser=playwright.chromium.launch(**chromium_options())
    for path in ['/next/index.html','/mosaic/index.html']:
        mosaic=path.startswith('/mosaic')
        context=browser.new_context(viewport={'width':1100,'height':960})
        page=context.new_page()
        errors=[]
        page.on('pageerror',lambda error:errors.append(str(error)))
        page.route(BASE+'/__editing-copy',lambda route:route.fulfill(content_type='text/html',body=HOST))
        page.goto(BASE+'/__editing-copy')
        page.evaluate('([note,path])=>{notes.a=note;openEditor("a",path,false)}',[NOTE['note'],path])
        e=page.frame_locator('#editor')
        expect(e.get_by_role('textbox',name='Take a note' if mosaic else 'Message',exact=True)).to_be_visible()
        row=check_copy(page,e,mosaic)
        check_editing(context,page,e,row,mosaic)
        assert not errors,errors
        print(f'PASS {path}: clean duplicate, per-copy format choice, raw Markdown paste and workflow replacement, CJK stability and divider.',flush=True)
        context.close()
    browser.close()
