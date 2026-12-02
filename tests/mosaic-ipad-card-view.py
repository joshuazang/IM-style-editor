"""Exercise iPad touch Card View and the hardware-keyboard exception."""
from pathlib import Path
import re

from mosaic_helpers import open_more

scope = {'__file__': __file__}
phone_fixture = Path(__file__).with_name('mosaic-phone-keyboard.py').read_text()
exec(phone_fixture.split('try:\n with sync_playwright()', 1)[0], scope)
globals().update(scope)

PROFILES = [
    ('iPad Mini', 744, 1133, 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'),
    ('iPad desktop UA', 1194, 834, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15'),
]
FULLSCREEN = re.compile(r'\bcard-fullscreen\b')


def run(browser, name, width, height, user_agent):
    context = browser.new_context(viewport={'width': width, 'height': height}, user_agent=user_agent,
                                  is_mobile=True, has_touch=True, reduced_motion='reduce')
    context.add_init_script("""window.keyboardViewport = new EventTarget();
        Object.assign(keyboardViewport, {width: innerWidth, height: innerHeight, offsetTop: 0, scale: 1});
        Object.defineProperty(window, 'visualViewport', {get: () => keyboardViewport});""")
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(f'http://127.0.0.1:{server.server_port}/tests/mosaic-host.html')
    page.evaluate('note=>{notes.a=note;openEditor("a","/mosaic/index.html",true)}', data['note'])
    editor = page.frame_locator('#editor')
    card = editor.locator('.card').first
    dialog = editor.locator('dialog')
    close = editor.get_by_role('button', name='Close', exact=True)
    body = editor.get_by_role('textbox', name='Card body', exact=True)
    tools = editor.locator('.card-detail-tools')

    def viewport(visible_height, top=0):
        dialog.evaluate('''(node,[height,offsetTop])=>{
            Object.assign(keyboardViewport,{height,offsetTop});
            keyboardViewport.dispatchEvent(new Event("resize"));
            keyboardViewport.dispatchEvent(new Event("scroll"));
        }''', [visible_height, top])
        settle()

    def settle():
        dialog.evaluate('()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')

    def full(visible_height=height, top=0):
        expect(dialog).to_have_class(FULLSCREEN)
        bounds = dialog.bounding_box()
        assert abs(bounds['width']-width) < 1, bounds
        assert abs(bounds['height']-visible_height) < 1 and abs(bounds['y']-top) < 1, bounds
        assert tools.bounding_box()['y'] + tools.bounding_box()['height'] <= top+visible_height+1

    def caret_visible():
        bounds = body.evaluate('''node=>{
            const view = node.imRich.view, caret = view.coordsAtPos(view.state.selection.head);
            const {top,bottom} = node.closest('.card-detail-scroll').getBoundingClientRect();
            return {top,bottom,caret};
        }''')
        assert bounds['caret']['top'] >= bounds['top'] and bounds['caret']['bottom'] <= bounds['bottom'], bounds
        expect(body).to_be_focused()

    def choose(name):
        open_more(editor)
        editor.get_by_role('menuitem', name='iPad Card View', exact=True).click()
        choice = dialog.get_by_role('button', name=name, exact=True)
        choice.click()
        expect(choice).to_have_attribute('aria-pressed','true')
        expect(choice).to_be_enabled()
        dialog.get_by_role('button', name='Done', exact=True).click()

    card.tap()
    full()
    expect(body).not_to_be_focused()
    expect(dialog).to_be_focused()
    assert page.evaluate('saves.length') == 0
    body.press('End')
    body.press('Control+End')
    # Typical docked keyboard pans and resizes the usable screen.
    viewport(410, 28)
    full(410, 28)
    caret_visible()
    body.press('Enter')
    page.keyboard.type('iPad keyboard edit')
    settle()
    caret_visible()
    tools.tap(position={'x': 40, 'y': 15})
    expect(body).not_to_be_focused()
    expect(dialog).to_be_visible()
    viewport(height)
    full()

    body.focus()
    viewport(440)
    pane = editor.locator('.card-detail-scroll').bounding_box()
    cdp = context.new_cdp_session(page)
    x, y = pane['x']+70, pane['y']+110
    cdp.send('Input.dispatchTouchEvent', {'type':'touchStart','touchPoints':[{'x':x,'y':y}]})
    for delta in [18,43,72]:
        cdp.send('Input.dispatchTouchEvent', {'type':'touchMove','touchPoints':[{'x':x,'y':y+delta}]})
    cdp.send('Input.dispatchTouchEvent', {'type':'touchEnd','touchPoints':[]})
    expect(body).not_to_be_focused()
    expect(dialog).to_be_visible()
    viewport(height)
    expected = body.evaluate('n=>n.value')
    close.click()
    expect(dialog).not_to_be_visible()
    assert scope['parse'](page.evaluate('notes.a.content.text'))['messages'][0]['text'] == expected

    # Opening with a hardware key keeps the compact card and starts at the end.
    card.press('Enter')
    expect(body).to_be_focused()
    expect(dialog).not_to_have_class(FULLSCREEN)
    assert dialog.bounding_box()['width'] < width
    assert body.evaluate('n=>n.selectionStart===n.value.length')
    # Software keyboard appearing again switches the same open card back to
    # fullscreen. A resized host iframe can shrink the layout viewport itself.
    body.evaluate('n=>window.testEditorNode=n')
    page.locator('#editor').evaluate('n=>n.style.height="430px"')
    expect(dialog).to_have_class(FULLSCREEN)
    full(430)
    caret_visible()
    assert body.evaluate('n=>n===window.testEditorNode&&n.selectionStart===n.value.length')
    page.locator('#editor').evaluate('n=>n.style.height="100%"')
    settle()
    close.click()
    expect(dialog).not_to_be_visible()
    card.tap()
    full()
    expect(body).not_to_be_focused()
    close.click()
    expect(dialog).not_to_be_visible()

    choose('Windowed')
    page.evaluate('openEditor("a","/mosaic/index.html",true)')
    card.tap()
    expect(body).to_be_focused()
    expect(dialog).not_to_have_class(FULLSCREEN)
    viewport(420)
    caret_visible()
    expect(dialog).not_to_have_class(FULLSCREEN)
    viewport(height)
    close.click()
    expect(dialog).not_to_be_visible()
    choose('Full Screen')
    card.press('Enter')
    full()
    expect(body).not_to_be_focused()
    close.click()
    expect(dialog).not_to_be_visible()
    choose('Automatic')
    saved = scope['parse'](page.evaluate('notes.a.content.text'))
    assert saved['messages'][0]['text'] == expected
    assert 'mosaicIPadCardView' not in saved['settings']
    assert not errors, errors
    print(f'PASS {name}: fullscreen touch mode, keyboard fit and dismissal, visible caret, hardware opening, live fallback and saved mode.', flush=True)
    context.close()


try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(**chromium_options())
        for profile in PROFILES:
            run(browser, *profile)
        browser.close()
finally:
    server.shutdown()
