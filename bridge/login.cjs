'use strict'

// Runs inside QQ's visible login renderer. Never read avatar or account data.
function savedButton() {
  const layouts = [
    ['.login-new-panel .quick-page', '.account-list--single .avatar-item.is-selected'],
    ['.login-panel .auto-login .single-login', '.single-avatar']
  ]
  const matches = []
  for (const [panel, avatar] of layouts) {
    for (const box of document.querySelectorAll(panel)) {
      if (!box.clientWidth || box.querySelectorAll(avatar).length !== 1) continue
      const buttons = box.querySelectorAll('button.login-btn')
      if (buttons.length !== 1) continue
      const btn = buttons[0]
      if (btn.clientWidth && btn.innerText.trim() === '登录' && !btn.disabled) matches.push(btn)
    }
  }
  if (matches.length === 1) return matches[0]
}
module.exports = {savedButton}
