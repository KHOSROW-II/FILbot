'use strict';

function computeProjectionAspect(columns, rows, cellAspect = 0.5) {
  const width = Math.max(1, Number(columns) || 1);
  const height = Math.max(1, Number(rows) || 1);
  const ratio = Number.isFinite(cellAspect) && cellAspect > 0
    ? Math.max(0.25, Math.min(1.25, cellAspect)) : 0.5;
  return width / height * ratio;
}

function buildPerspectiveFrustum(verticalFovDegrees, aspect) {
  const fov = Math.max(1, Math.min(150, Number(verticalFovDegrees) || 72));
  const safeAspect = Math.max(0.05, Math.min(10, Number(aspect) || 0.5));
  const halfHeight = Math.tan((fov * Math.PI / 180) / 2);
  const halfWidth = halfHeight * safeAspect;
  return {
    topLeft: { x: -halfWidth, y: halfHeight, z: -1 },
    topRight: { x: halfWidth, y: halfHeight, z: -1 },
    bottomLeft: { x: -halfWidth, y: -halfHeight, z: -1 },
    bottomRight: { x: halfWidth, y: -halfHeight, z: -1 }
  };
}

function interpolateFrustumRay(frustum, horizontal, vertical) {
  const u = Math.max(0, Math.min(1, Number(horizontal) || 0));
  const v = Math.max(0, Math.min(1, Number(vertical) || 0));
  const lerp = (a, b, amount) => a + (b - a) * amount;
  const left = {
    x: lerp(frustum.topLeft.x, frustum.bottomLeft.x, v),
    y: lerp(frustum.topLeft.y, frustum.bottomLeft.y, v),
    z: lerp(frustum.topLeft.z, frustum.bottomLeft.z, v)
  };
  const right = {
    x: lerp(frustum.topRight.x, frustum.bottomRight.x, v),
    y: lerp(frustum.topRight.y, frustum.bottomRight.y, v),
    z: lerp(frustum.topRight.z, frustum.bottomRight.z, v)
  };
  return {
    x: lerp(left.x, right.x, u),
    y: lerp(left.y, right.y, u),
    z: lerp(left.z, right.z, u)
  };
}

module.exports = { computeProjectionAspect, buildPerspectiveFrustum, interpolateFrustumRay };
