// Only offer spelling in prose, never Markdown code, URL targets or technical tokens.
export function spellingCandidate(value,start,end=start){
 if(typeof value!=='string'||start!==end||start<1||start>value.length)return null;
 let right=start;if(value[right-1]===' ')right--;if(/[.,!?;:'’"]/.test(value[right-1]||''))right--;
 if(!/\p{L}/u.test(value[right-1]||''))return null;
 let left=right;while(left>0&&/[\p{L}'’]/u.test(value[left-1]))left--;while(right<value.length&&/[\p{L}'’]/u.test(value[right]))right++;
 while(left<right&&/['’]/.test(value[left]))left++;while(right>left&&/['’]/.test(value[right-1]))right--;
 const word=value.slice(left,right);if(word.length<2||word.length>80||!/^\p{L}+(?:['’]\p{L}+)*$/u.test(word)||/^\p{Lu}{2,}$/u.test(word)||/\p{Ll}\p{Lu}/u.test(word))return null;
 const prefix=value.slice(0,left),lineStart=prefix.lastIndexOf('\n')+1,line=prefix.slice(lineStart);
 let fence=null;for(const match of prefix.matchAll(/^ {0,3}(`{3,}|~{3,})(.*)$/gm)){if(!fence)fence={char:match[1][0],length:match[1].length};else if(match[1][0]===fence.char&&match[1].length>=fence.length&&!match[2].trim())fence=null;}
 if(fence||/^ {0,3}(`{3,}|~{3,})/.test(value.slice(lineStart,start)))return null;
 let inline=0;for(const match of line.matchAll(/`+/g)){if(line[match.index-1]==='\\')continue;if(!inline)inline=match[0].length;else if(inline===match[0].length)inline=0;}if(inline)return null;
 if(line.lastIndexOf('](')>line.lastIndexOf(')')||line.lastIndexOf('<')>line.lastIndexOf('>'))return null;
 let a=left,b=right;while(a>0&&!/\s/.test(value[a-1]))a--;while(b<value.length&&!/\s/.test(value[b]))b++;
 const token=value.slice(a,b);if(/[_@\\/]|[\p{L}\d]\.[\p{L}\d]|\d/u.test(token))return null;
 return {word,start:left,end:right,caret:start};
}
