// 封面图 URL 工具：把 VRChat 原图 URL 转成 CDN 缩略图 URL
// 原图：https://api.vrchat.cloud/api/1/file/{fileId}/{version}/file
// 缩略：https://api.vrchat.cloud/api/1/image/{fileId}/{version}/{size}
// 实测 256px 约 86KB，原图约 676KB，体积差 ~7.8 倍，卡片网格用缩略图足够

/**
 * @param {string} imageUrl 原始封面 URL
 * @param {number} size 期望边长（128/256/512）
 * @returns {string} 缩略图 URL；无法识别时原样返回
 */
export function thumbUrl(imageUrl, size = 256) {
  if (!imageUrl) return '';
  const m = String(imageUrl).match(/\/api\/1\/file\/([^/]+)\/([^/]+)\/file/);
  if (!m) return imageUrl;
  return `https://api.vrchat.cloud/api/1/image/${m[1]}/${m[2]}/${size}`;
}

/**
 * 给世界对象补上 thumbUrl 字段（不覆盖原 imageUrl）
 */
export function withThumb(world, size = 256) {
  if (!world || !world.imageUrl) return world;
  return { ...world, thumbUrl: thumbUrl(world.imageUrl, size) };
}
