import React from 'react'
import githubLogo from '../assets/social/github.svg'
import bilibiliLogo from '../assets/social/bilibili.svg'
import '../styles/home-ticker.css'

const FEATURES = [
  '截图定位教程卡点',
  '按时间整理操作步骤',
  '结合画面、语音与字幕',
  '点时间戳回看原视频',
]

export default function HomeTicker() {
  return (
    <footer className="home-ticker">
      <div className="home-ticker__window">
        <div className="home-ticker__flow">
          <ul className="home-ticker__group" role="list" aria-label="视频解析功能">
            {FEATURES.map(feature => <li key={feature}>{feature}</li>)}
          </ul>
          <ul className="home-ticker__group home-ticker__group--repeat" aria-hidden="true">
            {FEATURES.map(feature => <li key={feature}>{feature}</li>)}
          </ul>
        </div>
      </div>
      <nav className="home-ticker__nav" aria-label="项目链接">
        <a href="https://github.com/Teachmeplaycode/MyTargetProject" target="_blank" rel="noopener noreferrer"
          aria-label="GitHub" title="GitHub 仓库">
          <img src={githubLogo} width="25" height="25" alt="" />
        </a>
        <a href="https://space.bilibili.com/252073737" target="_blank" rel="noopener noreferrer"
          aria-label="B 站主页" title="B 站主页">
          <img src={bilibiliLogo} width="25" height="25" alt="" />
        </a>
      </nav>
    </footer>
  )
}
