"""Verify live search highlights and deep Card View navigation in both interfaces."""
import json
import os
from pathlib import Path
import re
import subprocess

from playwright.sync_api import expect, sync_playwright
from browser_engine import chromium_options
from mosaic_helpers import fill_search

BASE = os.environ['IM_STYLE_EDITOR_BASE_URL']
HOST = Path('tests/mosaic-host.html').read_text()
LONG_CARD = '\n\n'.join([
    'Opening paragraph',
    *(f'Paragraph {i:03d} with enough detail for a genuinely long card.' for i in range(128)),
    'The first **Nee**dle is here.',
    'Unrelated ending paragraph. ' * 10,
    'The second NEEDLE is here.',
])
SHORT_CARD = 'An **ordinary** line with needle and NEEDLE. İ and 中文. ||needle hidden||'
fixture = json.loads(subprocess.run(['node', '-e', r"""
const fs = require('node:fs'), vm = require('node:vm'), crypto = require('node:crypto');
const format = vm.runInNewContext(fs.readFileSync('shared/core/note-format.js','utf8')+';imFormat', {crypto, btoa});
const [short,long] = JSON.parse(fs.readFileSync(0,'utf8'));
const shortRecord = {id:format.newId(),title:'Needle index',text:short,reactions:[]};
const longRecord = {id:format.newId(),title:'Long card',text:long,reactions:[]};
const table = {id:format.newId(),title:'Wide card',reactions:[],text:
  '| A | B | C | D | E | F |\n| --- | --- | --- | --- | --- | --- |\n| 1 | 2 | 3 | 4 | 5 | rightmost |'};
const other = {id:format.newId(),text:'Unrelated item',reactions:['📚']};
const settings = {bubbleTheme:'lime',backgroundTheme:'sand',wallpaper:true,artwork:'classic',scale:1.12,
  reactionOrder:['📚'],deletedEmojis:[]};
console.log(JSON.stringify({ids:[shortRecord.id,longRecord.id],note:{uuid:'a',content_type:'Note',
  content:{text:format.portable([longRecord,shortRecord,table,other],settings)}}}));
"""], input=json.dumps([SHORT_CARD, LONG_CARD]), capture_output=True, text=True, check=True).stdout)


def run_im(editor):
    editor.get_by_role('button', name='Search and tags', exact=True).click()
    search = editor.get_by_role('textbox', name='Search messages', exact=True)
    short = editor.locator(f'[data-message-id="{fixture["ids"][0]}"]')
    search.fill('  NEEDLE  ')
    expect(short.locator('.message-title .im-search-match')).to_have_text('Needle')
    expect(short.locator('.message-title .im-search-match')).to_have_css('background-color','rgb(255, 223, 115)')
    expect(short.locator('.message-body > p > .im-search-match')).to_have_text(['needle', 'NEEDLE'])
    masked = short.locator('.im-spoiler .im-search-match')
    expect(masked).to_have_css('background-color', 'rgba(0, 0, 0, 0)')
    search.fill('ordinary line')
    expect(short.locator('.message-body .im-search-match')).to_have_text(['ordinary', ' line'])
    expect(short.locator('strong')).to_have_text('ordinary')
    search.fill('i')
    expect(short.locator('.message-body .im-search-match').filter(has_text='İ')).to_have_count(1)
    search.fill('中文')
    expect(short.locator('.message-body .im-search-match')).to_have_text('中文')
    search.fill('📚')
    expect(editor.locator('.message-reactions .im-search-match')).to_have_text('📚')
    search.fill('')
    expect(editor.locator('.im-search-match')).to_have_count(0)


def run_mosaic(page, editor):
    short = editor.locator(f'.card[data-id="{fixture["ids"][0]}"]')
    long = editor.locator(f'.card[data-id="{fixture["ids"][1]}"]')
    dialog = editor.locator('#modal')
    close = dialog.get_by_role('button', name='Close', exact=True)
    fill_search(editor, 'nEeDlE')
    expect(short.locator('.card-title .im-search-match')).to_have_text('Needle')
    expect(short.locator('.card-title .im-search-match')).to_have_css('background-color','rgb(255, 223, 115)')
    expect(short.locator('.card-body > p > .im-search-match')).to_have_text(['needle', 'NEEDLE'])
    expect(long).to_have_class(re.compile(r'\bis-truncated\b'))
    expect(long.locator('.im-search-match')).to_have_count(0)

    long.click()
    body = dialog.get_by_role('textbox', name='Card body', exact=True)
    expect(body).to_be_editable()
    expect(body.locator('.im-search-match')).to_have_text(['Nee', 'dle', 'NEEDLE'])
    expect(body.locator('strong')).to_have_text('Nee')
    scroll = dialog.locator('.card-detail-scroll')
    expect(dialog).not_to_have_class(re.compile(r'\bcard-is-moving\b'))
    first_hit = body.locator('.im-search-match').first
    assert first_hit.evaluate('''node=>{
        const bounds=node.closest('.card-detail-scroll').getBoundingClientRect();
        const line=node.getBoundingClientRect();
        return line.top >= bounds.top && line.bottom <= bounds.bottom &&
          node.closest('.card-detail-scroll').scrollTop > 1000;
    }''')
    assert body.evaluate('node=>node.ownerDocument.activeElement!==node')
    assert page.evaluate('saves.length') == 0
    close.click()
    expect(dialog).not_to_be_visible()
    expect(short.locator('.im-search-match').first).to_have_text('Needle')
    short.click()
    expect(dialog.locator('.detail-title .im-search-match')).to_have_text('Needle')
    expect(dialog.locator('.im-spoiler-edit .im-search-match')).to_have_css('background-color', 'rgba(0, 0, 0, 0)')
    expect(scroll).to_have_js_property('scrollTop', 0)
    close.click()
    expect(dialog).not_to_be_visible()
    editor.get_by_role('button', name='Clear all filters', exact=True).click()
    expect(editor.locator('.card .im-search-match')).to_have_count(0)
    long.click()
    expect(body).to_be_editable()
    expect(scroll).to_have_js_property('scrollTop', 0)
    expect(body.locator('.im-search-match')).to_have_count(0)
    close.click()
    expect(dialog).not_to_be_visible()

    fill_search(editor, 'rightmost')
    editor.get_by_role('listitem', name='Wide card', exact=True).click()
    expect(body.locator('.im-search-match')).to_have_text('rightmost')
    assert body.locator('.im-search-match').evaluate('''node=>{
        const table=node.closest('.im-md-table-wrap'), bounds=table.getBoundingClientRect();
        return table.scrollLeft>0 && node.getBoundingClientRect().right<=bounds.right+1;
    }''')
    close.click()
    expect(dialog).not_to_be_visible()

    page.evaluate('notes.read={...notes.a,uuid:"read",deleted:true};switchNote("read")')
    expect(editor.locator('#notice')).to_contain_text('This note is deleted')
    fill_search(editor, 'needle')
    long.click()
    expect(dialog.locator('.reader-body .im-search-match')).to_have_text(['Nee', 'dle', 'NEEDLE'])
    assert dialog.evaluate('node=>node.scrollTop>1000')
    assert page.evaluate('saves.length') == 0


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(**chromium_options())
    for width in [1100, 390]:
        phone = width < 600
        for mosaic in [False, True]:
            path = '/mosaic/index.html' if mosaic else '/next/index.html'
            context = browser.new_context(viewport={'width':width, 'height':844}, is_mobile=phone,
                                          has_touch=phone, locale='en-US')
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.route(BASE+'/__search-highlight', lambda route: route.fulfill(content_type='text/html', body=HOST))
            page.goto(BASE+'/__search-highlight')
            page.evaluate('([note,path,phone])=>{notes.a=note;openEditor("a",path,phone)}', [fixture['note'],path,phone])
            editor = page.frame_locator('#editor')
            expect(editor.get_by_role('textbox', name='Take a note' if mosaic else 'Message', exact=True)).to_be_visible()
            if mosaic:
                run_mosaic(page, editor)
            else:
                run_im(editor)
            assert not errors, errors
            assert page.evaluate('notes.a.content.text') == fixture['note']['content']['text']
            print(f'PASS {path} {width}px: search highlights, Markdown boundaries, and view-only navigation.', flush=True)
            context.close()
    browser.close()
