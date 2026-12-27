export function emblem(j,pct){
 const c='ixc'+j;
 return `<svg class="ix-emblem" viewBox="0 0 126 100" aria-hidden="true" style="stroke-width:2.4">
 <defs><linearGradient id="${c}" x2=".75" y2="1"><stop stop-color="#fff"/><stop offset=".4" stop-color="currentColor"/><stop offset="1" stop-color="currentColor" stop-opacity=".21"/></linearGradient>
 <radialGradient id="${c}b"><stop stop-color="currentColor" stop-opacity=".38"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></radialGradient></defs>
 <ellipse cx="64" cy="74" rx="62" ry="25" stroke="none" fill="url(#${c}b)"/>
 <g stroke-width="1.1"><ellipse cx="64" cy="72" rx="50" ry="17" opacity=".25"/><ellipse cx="64" cy="70" rx="43" ry="14" opacity=".55" stroke-dasharray="5 3"/><path d="M28 76q34 19 73-1" opacity=".75"/></g>
 <g stroke="url(#${c})" fill="currentColor" fill-opacity=".14" style="filter:drop-shadow(0 0 6px currentColor)">
 ${[
 '<g transform="rotate(-8 64 43) skewY(-2)"><rect x="41" y="21" width="46" height="52" rx="5"/><path d="M49 22v-4h29v4M56 26v-8h16v8z" fill="#143c60" fill-opacity="1"/><path d="M49 37l3 3 5-6M63 37h15M49 49l3 3 5-6M63 49h15M49 61l3 3 5-6M63 61h15" fill="none"/></g>',
 `<circle cx="64" cy="43" r="26" stroke-width="6" opacity=".34"/><circle cx="64" cy="43" r="26" pathLength="100" transform="rotate(-90 64 43)" stroke-dasharray="${pct} 100" stroke-width="5.5" fill="none"/><path d="M52 43l8 8 16-17" stroke-width="4" fill="none" stroke="#d5ffff"/>`,
 '<path d="M59 20Q64 11 70 20L97 64Q100 71 91 71H37Q29 71 32 64Z" stroke-width="3"/><path d="M64 34v16m0 9v.5" stroke="#fff4e8" stroke-width="5"/>',
 '<path d="M32 65L44 45 62 51 82 44 96 64 72 73 53 68 32 72zM53 68l9-17M72 73l-1-12"/><path d="M65 60Q45 40 45 31a20 20 0 1 1 40 0Q85 41 65 60z" fill-opacity=".28" stroke-width="3"/><circle cx="65" cy="31" r="7" stroke="#ebfaff"/>'
 ][j]}</g></svg>`
}
