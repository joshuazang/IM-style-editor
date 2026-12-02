"""Exercise native checklist copy and cut in both installed editors."""
import json
import os
from pathlib import Path
import subprocess

from playwright.sync_api import expect, sync_playwright
from browser_engine import chromium_options, fill_field

BASE = os.environ['IM_STYLE_EDITOR_BASE_URL']
TASKS = ('Before\n\n- [ ] Pack **bag**\n- [x] Book room\n'
         '  - [ ] Confirm dates\n  - [x] Pay deposit\n- Ordinary bullet')
HOST = Path('tests/mosaic-host.html').read_text()
NOTE = json.loads(subprocess.run(['node', '-e', """
const fs=require('node:fs'), vm=require('node:vm'), crypto=require('node:crypto');
const format=vm.runInNewContext(fs.readFileSync('shared/core/note-format.js','utf8')+';imFormat',{crypto,btoa});
const note={uuid:'a',content_type:'Note',content:{text:format.portable([
  {id:format.newId(),text:process.argv[1],reactions:[]}
],{})}};
console.log(JSON.stringify(note));
""", TASKS], capture_output=True, text=True, check=True).stdout)


def clipboard(field, event_type='copy'):
    return field.evaluate('''(node,type)=>{
        const data=new DataTransfer();
        const event=new ClipboardEvent(type,{clipboardData:data,bubbles:true,cancelable:true});
        node.dispatchEvent(event);
        return {plain:data.getData('text/plain'),html:data.getData('text/html'),handled:event.defaultPrevented};
    }''', event_type)


def select(field, first, last, length=None):
    field.press('Control+End')
    field.evaluate('''(node,[first,last,length])=>{
        const view=node.imRich.view,{doc,selection}=view.state;
        let from,to;
        doc.descendants((child,pos)=>{
            if(!child.isText)return;
            if(child.text.includes(first))from=pos+child.text.indexOf(first);
            if(child.text.includes(last))to=pos+child.text.indexOf(last)+(length??last.length);
        });
        view.dispatch(view.state.tr.setSelection(selection.constructor.create(doc,from,to)));
    }''', [first, last, length])


def reorder(page, field):
    fill_field(field,'- [ ] Alpha\n  - [x] Child\n- [x] Bravo\n- [ ] Charlie')
    rows = field.locator(':scope > ul > li')
    def labels():
        return rows.locator(':scope > .im-md-item > p').all_text_contents()

    first = rows.first
    text = first.locator(':scope > .im-md-item > p')
    checkbox = first.locator(':scope > .im-md-check')
    text.hover()
    expect(field.locator('[data-task-grip]')).to_have_count(0)
    assert text.evaluate('node=>getComputedStyle(node).cursor') == 'text'
    checkbox.hover()
    expect(checkbox).to_have_css('cursor','pointer')
    assert checkbox.evaluate('node=>getComputedStyle(node,"::after").content') == 'none'
    checkbox.hover(position={'x':5,'y':20})
    expect(checkbox).to_have_css('cursor','grab')
    assert checkbox.evaluate('node=>getComputedStyle(node,"::after").width') == '8px'
    assert checkbox.bounding_box()['x'] + 12 < text.bounding_box()['x']

    def gesture(cancel=False):
        destination = rows.nth(1)
        field.scroll_into_view_if_needed()
        field.evaluate('''node=>{
            const rows=node.querySelectorAll(':scope > ul > li');
            const upper=rows[0].querySelector('.im-md-check').getBoundingClientRect();
            const lower=rows[1].getBoundingClientRect();
            const bounds=node.getBoundingClientRect();
            const dragCenter=(upper.top+20+lower.top+lower.height/2+4)/2;
            node.scrollTop+=dragCenter-(bounds.top+Math.min(bounds.bottom,innerHeight))/2;
        }''')
        start = checkbox.bounding_box()
        target = destination.bounding_box()
        x,y = target['x']+25,target['y']+target['height']/2+4
        assert checkbox.evaluate('(node,[x,y])=>node.contains(node.ownerDocument.elementFromPoint(x,y))',
                                 [start['x']+5,start['y']+20]), start
        assert destination.evaluate('(node,[x,y])=>node.contains(node.ownerDocument.elementFromPoint(x,y))',[x,y]), target
        page.mouse.move(start['x']+5,start['y']+20)
        page.mouse.down()
        page.mouse.move(x,y,steps=14)
        expect(destination).to_have_attribute('data-task-drop','after')
        if cancel:
            page.keyboard.press('Escape')
        page.mouse.up()
        expect(field.locator('[data-task-drop],[data-task-dragging]')).to_have_count(0)

    gesture(cancel=True)
    assert labels() == ['Alpha','Bravo','Charlie']
    gesture()
    assert labels() == ['Bravo','Alpha','Charlie']
    expect(rows.nth(1).locator('li')).to_contain_text('Child')
    expect(rows.nth(1).locator('li .im-md-check')).to_have_attribute('aria-checked','true')
    expect(rows.first.locator(':scope > .im-md-check')).to_have_attribute('aria-checked','true')
    expect(rows.nth(1).locator(':scope > .im-md-check')).to_have_attribute('aria-checked','false')
    field.press('Control+z')
    assert labels() == ['Alpha','Bravo','Charlie']
    gesture()
    assert labels() == ['Bravo','Alpha','Charlie']
    rows.first.locator(':scope > .im-md-check').click()
    expect(rows.first.locator(':scope > .im-md-check')).to_have_attribute('aria-checked','false')
    assert labels() == ['Bravo','Alpha','Charlie']


def run(browser, path, width):
    phone = width < 600
    mosaic = path.startswith('/mosaic')
    context = browser.new_context(viewport={'width': width, 'height': 844 if phone else 960}, is_mobile=phone,
                                  has_touch=phone, permissions=['clipboard-read', 'clipboard-write'])
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.route(BASE+'/__checklist-copy', lambda route: route.fulfill(content_type='text/html', body=HOST))
    page.goto(BASE+'/__checklist-copy')
    page.evaluate('([note,path,phone])=>{notes.a=note;openEditor("a",path,phone)}', [NOTE,path,phone])
    editor = page.frame_locator('#editor')
    capture = editor.get_by_role('textbox', name='Take a note' if mosaic else 'Message', exact=True)
    expect(capture).to_be_visible()

    if not mosaic:
        # The browser can also select an already-sent message.
        rendered = editor.locator('.message-body').first
        expect(rendered.get_by_role('checkbox')).to_have_count(4)
        rendered.evaluate('''node=>{
            const range=node.ownerDocument.createRange();
            range.selectNodeContents(node);
            const selection=node.ownerDocument.getSelection();
            selection.removeAllRanges();selection.addRange(range);
        }''')
        assert clipboard(rendered) == {'plain':TASKS,'html':'','handled':True}

    fill_field(capture, TASKS)
    capture.press('Control+a')
    assert clipboard(capture) == {'plain':TASKS,'html':'','handled':True}
    if not phone:
        capture.press('Control+c')
        page.wait_for_function('(value)=>navigator.clipboard.readText().then(text=>text===value)', arg=TASKS)
    fill_field(capture,'')

    if mosaic:
        editor.locator('.card .card-body > p').first.click()
        field = editor.get_by_role('textbox', name='Card body', exact=True)
    else:
        editor.locator('[data-message-id]').first.click(button='right')
        editor.get_by_role('menuitem', name='Edit', exact=True).click()
        field = editor.get_by_role('textbox', name='Edit message', exact=True)
    expect(field).to_be_editable()
    original = field.evaluate('node=>node.value')
    field.press('Control+a')
    copied = clipboard(field)
    assert copied == {'plain':TASKS,'html':'','handled':True}
    assert field.evaluate('node=>node.value') == original

    select(field,'Book room','Book room',4)
    fragment = clipboard(field)
    assert fragment['plain'] == 'Book' and fragment['html']
    select(field,'Confirm dates','Pay deposit')
    assert clipboard(field) == {'plain':'- [ ] Confirm dates\n- [x] Pay deposit','html':'','handled':True}
    select(field,'Confirm dates','Ordinary bullet')
    nested = clipboard(field)['plain']
    assert '[x] Book room' not in nested and nested.count('[ ]') == nested.count('[x]') == 1
    assert 'Confirm dates' in nested and nested.endswith('- Ordinary bullet'), nested

    field.press('Control+a')
    assert clipboard(field,'cut') == copied
    expect(field).to_have_js_property('value','')
    field.press('Control+z')
    expect(field.get_by_role('checkbox')).to_have_count(4)
    field.press('Control+a')
    assert clipboard(field) == copied
    fill_field(field,copied['plain'])
    checks = field.get_by_role('checkbox')
    assert [check.get_attribute('aria-checked') for check in checks.all()] == ['false','true','false','true']
    expect(field.locator('strong')).to_have_text('bag')
    if not phone:
        reorder(page,field)
        saved = field.evaluate('node=>node.value')
        editor.get_by_role('button', name='Close' if mosaic else 'Save changes', exact=True).click()
        page.wait_for_function('text=>notes.a.content.text.includes(text)',arg=saved)
        expect(field).to_have_count(0)
    else:
        expect(field.locator('[data-task-grip]')).to_have_count(0)
    assert not errors, errors
    print(f'PASS {path} {width}px: task Markdown clipboard, cut/undo and paste, desktop grip, reorder and touch isolation.',flush=True)
    context.close()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(**chromium_options())
    for width in [390,1100]:
        for path in ['/next/index.html','/mosaic/index.html']:
            run(browser,path,width)
    browser.close()
