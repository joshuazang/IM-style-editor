"""Exercise native checklist copy and cut in both installed editors."""
import json
import os
from pathlib import Path
import re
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
        marker = page.frame_locator('#editor').locator('.im-task-drop-preview')
        expect(marker).to_be_visible()
        expect(marker).to_have_attribute('data-side','after')
        if cancel:
            page.keyboard.press('Escape')
        page.mouse.up()
        expect(marker).to_have_count(0)
        expect(field.locator('[data-task-dragging]')).to_have_count(0)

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


def drag_across_document(page, field, mosaic):
    editor = page.frame_locator('#editor')
    marker = editor.locator('.im-task-drop-preview')
    scroller = editor.locator('.card-detail-scroll') if mosaic else field

    def rows():
        return field.locator(':scope > ul > li > .im-md-item > p').all_text_contents()

    def grab(checkbox):
        checkbox.scroll_into_view_if_needed()
        box = checkbox.bounding_box()
        x, y = box['x']+5, box['y']+20
        assert checkbox.evaluate('(node,[x,y])=>node.contains(document.elementFromPoint(x,y))', [x,y]), box
        page.mouse.move(x,y)
        page.mouse.down()

    def drop(target, after=False, line=None):
        target.scroll_into_view_if_needed()
        box = target.bounding_box()
        if line:
            row_bounds = '''(node,text)=>{
                const range=document.createRange();
                range.selectNode([...node.childNodes].find(child=>child.textContent===text));
                const {top,height}=range.getClientRects()[0];
                return {top,height};
            }'''
            row = target.evaluate(row_bounds,line)
            scroller.evaluate('''(node,top)=>{
                const bounds=node.getBoundingClientRect();
                node.scrollTop+=top-(bounds.top+Math.min(bounds.bottom,innerHeight))/2;
            }''',row['top'])
            row = target.evaluate(row_bounds,line)
            y = row['top'] + (0.8 if after else 0.2)*row['height']
        else:
            y = box['y'] + (0.8 if after else 0.2)*box['height']
        page.mouse.move(box['x']+min(25,box['width']/2),y)
        expect(marker).to_be_visible()
        expect(marker).to_have_attribute('data-side','after' if after else 'before')
        page.mouse.up()
        expect(marker).to_have_count(0)

    # Each viewport starts with the destination out of sight. Hold at the edge
    # without emitting further pointermove events and let the editor scroll.
    tasks = [f'Task {i:02d}' for i in range(26)]
    fill_field(field, '\n'.join(f'- [{"x" if i==25 else " "}] {text}' for i,text in enumerate(tasks)))
    checks = field.get_by_role('checkbox')
    grab(checks.last)
    assert scroller.evaluate('node=>node.scrollTop') > 100
    box = scroller.bounding_box()
    page.mouse.move(box['x']+65,max(0,box['y'])+5)
    expect(scroller).to_have_js_property('scrollTop',0)
    drop(field.locator(':scope > ul > li').first)
    assert rows() == tasks[-1:]+tasks[:-1]
    expect(checks.first).to_have_attribute('aria-checked','true')

    grab(checks.first)
    box = scroller.bounding_box()
    page.mouse.move(box['x']+65,min(960,box['y']+box['height'])-5)
    scroller.evaluate('''node=>new Promise((resolve,reject)=>{
        const until=performance.now()+5000;
        const atEnd=()=>{
            if(node.scrollHeight-node.clientHeight-node.scrollTop<2)resolve();
            else if(performance.now()>until)reject(new Error('Drag did not scroll to the bottom'));
            else requestAnimationFrame(atEnd);
        };
        atEnd();
    })''')
    drop(field.locator(':scope > ul > li').last,after=True)
    assert rows() == tasks

    consecutive = ['Item '+str(i) for i in range(1,8)]
    checklist = '\n'.join('- [ ] '+text for text in consecutive)
    def edge_coordinates(row, after):
        row.scroll_into_view_if_needed()
        box = row.bounding_box()
        scroller.evaluate('''(node,y)=>{
            const bounds=node.getBoundingClientRect();
            node.scrollTop+=y-(bounds.top+Math.min(bounds.bottom,innerHeight))/2;
        }''',box['y']+(box['height'] if after else 0))
        box = row.bounding_box()
        return box['x']+25, box['y']+(box['height'] if after else 0)

    for after, numbered in ((False,False),(True,False),(True,True)):
        target_text = ('\n'.join(f'{i}. [ ] {text}' for i,text in enumerate(consecutive,1))
                       if numbered else checklist)
        source = ('- [x] Moving\n\nBetween\n\n'+target_text+'\n\nBelow' if after else
                  'Above\n\n'+target_text+'\n\nBetween\n\n- [x] Moving')
        fill_field(field,source)
        grab(field.locator('[aria-checked="true"]'))
        lists = field.locator(':scope > ul, :scope > ol')
        destination = lists.nth(1 if after else 0)
        edge_row = destination.locator(':scope > li').last if after else destination.locator(':scope > li').first
        x, y = edge_coordinates(edge_row,after)
        offset = 1 if after else -1
        page.mouse.move(x,y-4*offset)
        expect(marker).to_be_visible()
        expect(marker).to_have_attribute('data-side','after' if after else 'before')
        inside = marker.bounding_box()
        assert edge_row.evaluate('(node,[x,y])=>!node.contains(document.elementFromPoint(x,y))',[x,y+offset])
        page.mouse.move(x,y+offset)
        marker.evaluate('()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
        expect(marker).to_be_visible()
        outside = marker.bounding_box()
        assert all(abs(inside[key]-outside[key])<1 for key in inside), [inside,outside]
        page.mouse.up()
        expect(lists).to_have_count(1)
        assert lists.locator(':scope > li > .im-md-item > p').all_text_contents() == (
            consecutive+['Moving'] if after else ['Moving']+consecutive)
        expect(field.locator('[aria-checked="true"]')).to_have_count(1)
        # Nudging the current edge row itself outside the list is also a no-op.
        before = field.evaluate('node=>node.value')
        edge_check = field.locator('[aria-checked="true"]')
        grab(edge_check)
        x, y = edge_coordinates(edge_check.locator('..'),after)
        page.mouse.move(x,y+offset)
        expect(marker).to_have_count(1)
        expect(marker).to_be_hidden()
        page.mouse.up()
        expect(field).to_have_js_property('value',before)

    fill_field(field,checklist+'\n\n\n\nFollow-up\n\n- [x] Moving')
    grab(field.locator('[aria-checked="true"]'))
    drop(field.get_by_text('Follow-up',exact=True))
    expect(field.locator(':scope > ul + p + p + ul')).to_contain_text('Moving')
    expect(field.locator(':scope > ul').first.locator(':scope > li')).to_have_count(7)

    fill_field(field,'- [x] Moving\n\nBetween\n\n'+checklist+'\n  - [ ] Existing child\n\nBelow')
    grab(field.locator('[aria-checked="true"]'))
    drop(field.get_by_text('Existing child',exact=True),after=True)
    expect(field.locator(':scope > ul')).to_have_count(1)
    assert rows() == consecutive+['Moving']
    expect(field.locator(':scope > ul > li').nth(6).locator('li')).to_have_text('Existing child')
    expect(field.locator(':scope > ul > li').last.locator('li')).to_have_count(0)
    saved = field.evaluate('node=>node.value')
    assert re.search(r'^[-*] \[x\] Moving$',saved,re.MULTILINE)
    assert re.search(r'^ +[-*] \[ \] Existing child$',saved,re.MULTILINE)

    fill_field(field,'- [ ] Parent\n  - [ ] First child\n    - [ ] Grandchild\n  - [x] Second child\n- [ ] Last task')
    children = field.locator(':scope > ul > li > .im-md-item > ul > li > .im-md-item > p')
    grab(field.locator('[aria-checked="true"]'))
    drop(field.get_by_text('First child',exact=True))
    assert children.all_text_contents() == ['Second child','First child']
    grab(field.locator('[aria-checked="true"]'))
    drop(field.get_by_text('Grandchild',exact=True),after=True)
    assert children.all_text_contents() == ['First child','Second child']
    grab(field.locator('[aria-checked="true"]'))
    drop(field.get_by_text('Last task',exact=True),after=True)
    assert rows() == ['Parent','Last task','Second child']
    expect(children).to_have_text(['First child'])
    expect(field.get_by_text('Grandchild',exact=True)).to_be_visible()

    mixed = 'Intro text\n\n## Heading\n\n> Quoted text\n\n5. First\n6. Second\n\n- [x] **Solo**\n  - [ ] Child'
    fill_field(field,mixed)
    original = field.evaluate('node=>node.imRich.view.state.doc.toJSON()')
    solo = field.locator('li[data-checked="true"] > .im-md-check')
    grab(solo)
    drop(field.get_by_role('heading',name='Heading'))
    expect(field.locator(':scope > ul + h2')).to_have_text('Heading')
    expect(solo.locator('..').locator('strong')).to_have_text('Solo')
    expect(solo.locator('..').locator('li')).to_contain_text('Child')
    field.press('Control+z')
    assert field.evaluate('node=>node.imRich.view.state.doc.toJSON()') == original

    grab(solo)
    drop(field.locator('ol li').nth(1))
    expect(field.locator('ol')).to_have_count(2)
    expect(field.locator('ol').first).to_have_attribute('start','5')
    expect(field.locator('ol').last).to_have_attribute('start','6')
    expect(field.locator('ol + ul + ol')).to_contain_text('Second')
    field.press('Control+z')
    assert field.evaluate('node=>node.imRich.view.state.doc.toJSON()') == original

    grab(solo)
    drop(field.locator('blockquote p'),after=True)
    expect(field.locator('blockquote > ul > li > .im-md-check').first).to_have_attribute('aria-checked','true')

    wrapped = ' '.join(f'Word{i:02d}' for i in range(65))
    fill_field(field,wrapped+'\n\n- [x] Move this')
    grab(field.get_by_role('checkbox'))
    drop(field.locator(':scope > p').first,after=True,line=wrapped)
    before = field.locator(':scope > p').first.text_content()
    after = field.locator(':scope > ul + p').text_content()
    assert before and after and before+after == wrapped, [before,after]

    fill_field(field,'Line A\nLine B\nLine C\n\n- [x] Move this')
    grab(field.get_by_role('checkbox'))
    drop(field.locator(':scope > p').first,line='Line B')
    expect(field.locator(':scope > p').first).to_have_text('Line A')
    expect(field.locator(':scope > ul + p')).to_contain_text('Line B')
    expect(field.locator(':scope > ul + p')).to_contain_text('Line C')
    expect(field.locator(':scope > ul .im-md-check')).to_have_attribute('aria-checked','true')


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
        drag_across_document(page,capture,False)
        expect(editor.locator('.card' if mosaic else '[data-message-id]')).to_have_count(1)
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
        drag_across_document(page,field,mosaic)
        saved = field.evaluate('node=>node.value')
        editor.get_by_role('button', name='Close' if mosaic else 'Save changes', exact=True).click()
        page.wait_for_function('text=>notes.a.content.text.includes(text)',arg=saved)
        expect(field).to_have_count(0)
    else:
        expect(field.locator('[data-task-grip]')).to_have_count(0)
    assert not errors, errors
    print(f'PASS {path} {width}px: task Markdown clipboard, cut/undo and paste, both scroll directions, cross-block drops and touch isolation.',flush=True)
    context.close()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(**chromium_options())
    for width in [390,1100]:
        for path in ['/next/index.html','/mosaic/index.html']:
            run(browser,path,width)
    browser.close()
