/** The setup page's HTML: one self-contained document, no external resources. Paths are relative to the token. */
export const PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>设置家用路由器</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  body { max-width: 30rem; margin: 3rem auto; padding: 0 1.25rem; line-height: 1.6; }
  h1 { font-size: 1.4rem; margin-bottom: .25rem; }
  p.lead { opacity: .75; margin-top: 0; }
  label { display: block; margin-top: 1rem; font-weight: 600; }
  label small { font-weight: 400; opacity: .7; }
  input { box-sizing: border-box; width: 100%; padding: .55rem .7rem; margin-top: .3rem; font-size: 1rem; border: 1px solid #8888; border-radius: .4rem; background: transparent; color: inherit; }
  button { margin-top: 1.5rem; width: 100%; padding: .7rem; font-size: 1rem; border: 0; border-radius: .4rem; background: #2563eb; color: #fff; cursor: pointer; }
  button:disabled { opacity: .6; cursor: default; }
  .hint { font-size: .9rem; opacity: .75; margin-top: .3rem; }
  .chips button { width: auto; margin: .4rem .4rem 0 0; padding: .3rem .7rem; font-size: .9rem; background: #8882; color: inherit; }
  #result { margin-top: 1.25rem; padding: .8rem 1rem; border-radius: .4rem; display: none; white-space: pre-line; }
  #result.ok { display: block; background: #16a34a22; }
  #result.err { display: block; background: #dc262622; }
</style>
</head>
<body>
<h1>设置家用路由器</h1>
<p class="lead">填写路由器管理后台的地址和密码。密码只保存在这台电脑上，不会发给 AI。</p>
<form id="f" autocomplete="off">
  <label for="url">管理地址</label>
  <input id="url" name="url" placeholder="例如 http://192.168.1.1" required>
  <div class="hint" id="scan">正在查找家里的路由器…</div>
  <div class="chips" id="chips"></div>
  <label for="password">管理密码 <small>登录路由器后台用的密码，不是 Wi-Fi 密码（有些路由器两者相同）</small></label>
  <input id="password" name="password" type="password" required>
  <label for="username">管理员账号 <small>一般不用填</small></label>
  <input id="username" name="username">
  <button id="go" type="submit">保存并测试</button>
</form>
<div id="result"></div>
<script>
  const $ = (id) => document.getElementById(id)
  const show = (cls, text) => { const r = $('result'); r.className = cls; r.textContent = text }
  fetch('discover').then((r) => r.json()).then((list) => {
    if (!list.length) { $('scan').textContent = '没有自动找到路由器，请手动填写（一般印在路由器底部的标签上）。'; return }
    $('scan').textContent = list.length === 1 ? '找到了路由器：' : '找到了这些地址，点一个填入：'
    if (!$('url').value) $('url').value = list[0].url
    for (const f of list) {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = f.url.replace('http://', '') + '（' + f.label + '）'
      b.onclick = () => { $('url').value = f.url }
      $('chips').append(b)
    }
  }).catch(() => { $('scan').textContent = '请手动填写管理地址。' })
  $('f').onsubmit = async (e) => {
    e.preventDefault()
    $('go').disabled = true
    show('ok', '正在连接路由器并测试登录…')
    try {
      const res = await fetch('save', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: $('url').value, password: $('password').value, username: $('username').value }),
      })
      const r = await res.json()
      if (r.ok) {
        $('password').value = ''
        show('ok', '已保存，连接成功：' + r.label + (r.online !== undefined ? '，在线 ' + r.online + ' 台设备' : '') + '。现在可以关掉这个页面，回到 AI 助手继续。' + (r.note ? '\\n' + r.note : ''))
        $('f').querySelectorAll('input, button').forEach((el) => { el.disabled = true })
        return
      }
      let text = r.message || '保存失败'
      if (r.code === 'ROUTER_LOGIN_REJECTED') text += '\\n请仔细核对密码再试：连续输错多次，路由器会暂时锁定登录。'
      show('err', text)
    } catch {
      show('err', '页面已经关闭或超时，请回到 AI 助手重新获取设置链接。')
    }
    $('go').disabled = false
  }
</script>
</body>
</html>
`
