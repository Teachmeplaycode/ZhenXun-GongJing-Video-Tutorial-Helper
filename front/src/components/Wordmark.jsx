import React from 'react'
import { BRAND } from '../config/workspace'

export default function Wordmark({ stacked = false, className = '' }) {
  return (
    <span className={`wordmark${stacked ? ' wordmark--stacked' : ''} ${className}`} aria-label={BRAND.name}>
      <span className="wordmark__cn" aria-hidden="true"><span className="wordmark__frame">帧</span>寻</span>
      <span className="wordmark__en" aria-hidden="true">{BRAND.englishName}</span>
    </span>
  )
}
