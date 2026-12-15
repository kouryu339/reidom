const shapes = {
  play:'<path d="m8 5 10 7-10 7z" fill="currentColor" stroke="none"/>',
  pause:'<path d="M9 5v14m6-14v14" stroke-width="3"/>',
  rewind:'<path d="M5 5v14m13-14-10 7 10 7z"/>',
  repeat:'<path d="m15 3 4 4-4 4M5 12V9a2 2 0 0 1 2-2h12M9 21l-4-4 4-4m10-1v3a2 2 0 0 1-2 2H5"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>'
};
export const practiceIcon = key => '<svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+shapes[key]+'</svg>';
