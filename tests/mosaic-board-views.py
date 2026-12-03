"""Test Mosaic's saved Board layout and Card View backdrop in the real host frame."""
import json
import os
import subprocess
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from browser_engine import chromium_options, fill_field
from mosaic_helpers import choose_tag, open_more

BASE = os.environ['IM_STYLE_EDITOR_BASE_URL']
HOST = Path('tests/mosaic-host.html').read_text()
fixture = json.loads(subprocess.run(['node', '-e', """
const fs = require('node:fs'), vm = require('node:vm'), crypto = require('node:crypto');
const format = vm.runInNewContext(fs.readFileSync('shared/core/note-format.js','utf8')+';imFormat', {crypto, btoa});
const dates = ['2024-02-03T17:00:00Z','2024-02-03T04:59:00Z','2024-02-02T15:00:00Z',
 '2024-02-03T05:00:00Z','2024-02-04T17:00:00Z','2024-02-01T17:00:00Z',undefined];
const messages = dates.map((createdAt,i)=>({id:format.newId(),...(createdAt?{createdAt}:{}),text:'Card '+i,reactions:i===0||i===4?['📚']:[]}));
messages[5].editedAt = '2024-02-06T17:00Z';
const ids = messages.map(message=>message.id);
const settings = {mosaicCardOrder:[4,2,6,0,1,3,5].map(i=>ids[i]),pinnedMessageIds:[ids[4]]};
console.log(JSON.stringify({ids, note:{uuid:'a',content_type:'Note',content:{text:format.portable(messages,settings,'Keep this draft')}}}));
"""], capture_output=True, text=True, check=True).stdout)

def menu_option(editor, title):
    open_more(editor)
    return editor.get_by_role('menuitem', name=title, exact=True)

def choose(editor, title, name):
    menu_option(editor, title).click()
    dialog = editor.get_by_role('dialog')
    option = dialog.get_by_role('button', name=name, exact=True)
    option.click()
    expect(option).to_have_attribute('aria-pressed', 'true')
    expect(option).to_be_enabled()
    dialog.get_by_role('button', name='Done', exact=True).click()

def run(browser, width):
    phone = width < 600
    context = browser.new_context(viewport={'width': width, 'height': 844}, is_mobile=phone, has_touch=phone,
                                  timezone_id='America/Toronto', locale='en-US')
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.route(BASE+'/__mosaic-views', lambda route: route.fulfill(content_type='text/html', body=HOST))
    page.goto(BASE+'/__mosaic-views')
    page.evaluate('([note, phone])=>{notes.a=note;openEditor("a","/mosaic/index.html",phone)}', [fixture['note'], phone])
    editor = page.frame_locator('#editor')
    capture = editor.get_by_role('textbox', name='Take a note', exact=True)
    expect(capture).to_be_visible()
    ids = fixture['ids']
    def card(i):
        return editor.locator(f'.card[data-id="{ids[i]}"]')

    def order():
        return editor.locator('#board').evaluate('()=>layout.items.map(item=>item.message.id)')

    def day(label):
        return editor.locator('.board-date-select').filter(has_text=label)

    custom_order = [ids[i] for i in [4,2,6,0,1,3,5]]
    assert order() == custom_order
    expect(editor.locator('.board-date-select')).to_have_count(0)
    expect(menu_option(editor, 'Reset card order')).to_be_visible()
    page.keyboard.press('Escape')
    assert page.evaluate('saves.length') == 0

    fill_field(capture, 'Keep this unfinished draft')
    choose(editor, 'Board view', 'By Date')
    chronological_order = [ids[i] for i in [4,0,3,1,2,5,6]]
    assert order() == chronological_order
    expect(editor.locator('.board-date-select')).to_have_text(['Feb 3, 2024', 'Feb 2, 2024', 'Feb 1, 2024', 'Earlier'])
    assert card(4).bounding_box()['y'] < day('Feb 3').bounding_box()['y']
    assert day('Feb 3').bounding_box()['height'] <= 32
    section_gap = card(1).bounding_box()['y'] - max(card(i).bounding_box()['y'] + card(i).bounding_box()['height'] for i in [0,3])
    assert 40 <= section_gap <= 54, section_gap
    expect(menu_option(editor, 'Reset card order')).to_have_count(0)
    page.keyboard.press('Escape')

    saves = page.evaluate('saves.length')
    card(0).press('Alt+ArrowDown')
    if not phone:
        a, b = [card(i).bounding_box() for i in [0,3]]
        page.mouse.move(a['x'] + 20, a['y'] + 20)
        page.mouse.down()
        page.mouse.move(b['x'] + 20, b['y'] + 20, steps=12)
        assert editor.locator('.is-drag-placeholder').count() == 0
        page.mouse.up()
    assert page.evaluate('saves.length') == saves and order() == chronological_order

    capture.focus()
    if phone:
        day('Feb 3').tap()
    else:
        day('Feb 3').click()
    expect(editor.locator('.selection-description')).to_have_text('2 / 7 selected')
    expect(day('Feb 3')).to_have_attribute('aria-pressed','true')
    expect(editor.locator('.is-pinned.selected')).to_have_count(0)
    day('Feb 2').click()
    expect(editor.locator('.selection-description')).to_have_text('4 / 7 selected')
    card(0).click()
    expect(day('Feb 3')).to_have_attribute('aria-pressed','false')
    day('Feb 3').click()
    expect(editor.locator('.selection-description')).to_have_text('4 / 7 selected')
    day('Feb 3').click()
    expect(editor.locator('.selection-description')).to_have_text('2 / 7 selected')
    day('Feb 2').click()
    expect(editor.locator('.selection-description')).not_to_be_visible()
    expect(capture).to_have_js_property('value', 'Keep this unfinished draft')

    choose_tag(editor, 'Filter by 📚')
    day('Feb 3').click()
    expect(editor.locator('.selection-description')).to_have_text('1 / 7 selected')
    expect(editor.locator('.card.selected')).to_have_attribute('data-id', ids[0])
    day('Feb 3').click()
    editor.get_by_role('button', name='Clear all filters', exact=True).click()

    def backdrop(dialog):
        return dialog.evaluate('''node=>{const style=getComputedStyle(node,'::backdrop');
          return [style.backgroundColor,style.backdropFilter]}''')

    dialog = editor.locator('#modal')
    choose(editor, 'Color palette', 'Sand')
    card(0).click()
    expect(dialog).to_be_visible()
    low = ['rgba(32, 56, 41, 0.333)', 'none']
    assert backdrop(dialog) == low
    editor.get_by_role('button', name='Close', exact=True).click()
    choose(editor, 'Card View dimming', 'High')
    card(0).click()
    expect(dialog).to_be_visible()
    assert backdrop(dialog) == ['rgba(0, 0, 0, 0.6)', 'none']
    editor.get_by_role('button', name='Close', exact=True).click()
    menu_option(editor, 'Board view').click()
    assert backdrop(dialog) == ['rgba(32, 56, 41, 0.333)', 'blur(4px)']
    editor.get_by_role('button', name='Done', exact=True).click()

    page.evaluate('notes.b={uuid:"b",content_type:"Note",content:{text:""}};switchNote("b")')
    expect(editor.locator('html')).to_have_attribute('data-mosaic-card-backdrop','low')
    page.evaluate('switchNote("a")')
    expect(editor.locator('html')).to_have_attribute('data-mosaic-card-backdrop','high')

    page.evaluate('(phone)=>openEditor("a","/mosaic/index.html",phone)', phone)
    expect(day('Feb 3')).to_be_visible()
    expect(editor.locator('html')).to_have_attribute('data-mosaic-card-backdrop','high')
    choose(editor, 'Card View dimming', 'Low')
    choose(editor, 'Board view', 'Custom Order')
    assert order() == custom_order
    expect(editor.locator('.board-date-select')).to_have_count(0)
    expect(capture).to_have_js_property('value', 'Keep this unfinished draft')
    assert not errors, errors
    context.close()
    print(f'PASS {width}px: compact date spacing ({section_gap:.0f}px), local creation days, pinned section, date selection, drag lock, stored custom order, draft and scoped dimming.')

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(**chromium_options())
    for width in [1100,390]:
        run(browser, width)
    browser.close()
