"""Semantic evidence in crop coordinates, shared by shape inference and CAD."""
from dataclasses import dataclass
from functools import lru_cache
import hashlib
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from hybrid_photo import classify, nearest_foreground


@dataclass
class SemanticPlan:
    rgb: np.ndarray
    detections: list
    evidence: list
    people: np.ndarray
    seats: np.ndarray
    dense: bool

    def stats(self):
        return dict(denseSegmentation=self.dense, peoplePixels=int(self.people.sum()),
                    seatPixels=int(self.seats.sum()), instances=len(self.evidence))


@lru_cache(maxsize=1)
def _segmenter():
    """Use the optional local torchvision checkpoint, never download on a request."""
    path = Path(__file__).parent / 'models' / 'lraspp_mobilenet_v3_large-d234d4ea.pth'
    if not path.is_file():
        return None
    if hashlib.sha256(path.read_bytes()).hexdigest() != 'd234d4eae9d55d5f76de18b77cf0dc62c66fe5c5482758209d00f950c92bb280':
        raise ValueError('Unexpected LR-ASPP checkpoint digest')
    import torch
    from torchvision.models.segmentation import lraspp_mobilenet_v3_large, LRASPP_MobileNet_V3_Large_Weights
    weights = LRASPP_MobileNet_V3_Large_Weights.DEFAULT
    model = lraspp_mobilenet_v3_large(weights=None, weights_backbone=None)
    model.load_state_dict(torch.load(path, weights_only=True, map_location='cpu'))
    return model.eval(), weights.transforms(), weights.meta['categories']


def dense_people(rgb):
    try:
        engine = _segmenter()
        if engine is None:
            return None
        import torch
        model, transform, labels = engine
        with torch.inference_mode():
            logits = model(transform(Image.fromarray(rgb))[None])['out'][0]
            probability = logits.softmax(0)[labels.index('person')].numpy()
        return cv2.resize(probability, rgb.shape[1::-1])
    except Exception as exc:
        print(f'[hybrid] Dense people segmentation unavailable, using instance masks: {exc}')
        return None


def plan(rgb, alpha, detections, masks, probability):
    """Only remove supported occluders. Keep counters, screens and the source mask."""
    fg = alpha > 128
    h, w = fg.shape
    people = np.zeros_like(fg)
    seats = np.zeros_like(fg)
    protected = np.zeros_like(fg)
    evidence = classify(rgb, detections, masks) if len(masks) == len(detections) else []
    chair_count = sum(obj['label'] == 'chair' for obj, _ in evidence)
    for obj, mask in evidence:
        label = obj['label']
        if label == 'counter' or (label == 'tv' and mask.sum() > .01*h*w):
            protected |= mask
        if label == 'person' and (probability is None or np.mean(probability[mask]) > .32):
            people |= mask
        if label == 'chair' and chair_count >= 2 and fg[mask].mean() > .93:
            y, x = np.where(mask)
            # Keep partial seats and large foreground furniture as depth anchors.
            if .07*h < np.ptp(y) < .34*h and y.max() < .97*h and y.mean() > .45*h and np.ptp(x) < .2*w:
                seats |= mask
    if probability is not None:
        # Hysteresis retains limbs connected to a confident core, including
        # adjacent people when the instance detector cannot separate a crowd.
        n, ids, boxes, centers = cv2.connectedComponentsWithStats((probability > .38).astype('uint8'))
        strong = np.bincount(ids[probability > .86], minlength=n)
        keep = (strong >= max(12, .0002*h*w)) & (boxes[:, 3] > .085*h) & (centers[:, 1] > .32*h)
        keep[0] = False
        people |= keep[ids]
    people &= fg & ~protected
    seats &= fg & ~protected & ~people
    if people.sum() > .42 * fg.sum():
        people.fill(False)
    if seats.sum() > .09 * fg.sum():
        seats.fill(False)
    # A narrow halo prevents the residual outlines from becoming solid ribs.
    radius = max(1, round(max(h, w) / 320))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2*radius+1,)*2)
    missing = cv2.dilate((people | seats).astype('uint8'), kernel).astype(bool) & fg & ~protected
    conditioned = rgb.copy()
    if missing.any() and missing.sum() < .48 * fg.sum():
        # Do not diffuse unrelated exhibition-hall colors across the outer edge.
        source = nearest_foreground(rgb, fg & ~missing)
        restored = cv2.inpaint(source, missing.astype('uint8'), 3, cv2.INPAINT_NS)
        conditioned[missing] = restored[missing]
    else:
        people.fill(False)
        seats.fill(False)
    return SemanticPlan(conditioned, detections, evidence, people, seats, probability is not None)


def prepare(rgb, alpha, segment_boxes_fn, condition=True):
    from hybrid_sculta_decompose import _detect_swappable_objects_vlm, _detect_green_foliage_boxes, _bbox_iou
    if condition:
        detections = _detect_swappable_objects_vlm(rgb)
    else:
        from hybrid_sculta_decompose import _CONTROL_QUERY
        detections = _detect_swappable_objects_vlm(rgb, _CONTROL_QUERY)
    for obj in _detect_green_foliage_boxes(rgb, alpha):
        if all(_bbox_iou(obj['bbox2d'], other['bbox2d']) < .25 for other in detections):
            detections.append(obj)
    masks = []
    if detections and segment_boxes_fn is not None:
        h, w = alpha.shape
        boxes = [(np.asarray(item['bbox2d']) * [w, h, w, h]).tolist() for item in detections]
        try:
            result = segment_boxes_fn(Image.fromarray(rgb), boxes)
            if result is not None:
                masks = list(result)
        except Exception as exc:
            print(f'[hybrid] Instance masks unavailable: {exc}')
    if not condition:
        evidence = classify(rgb, detections, masks) if len(masks) == len(detections) else []
        empty = np.zeros_like(alpha, dtype=bool)
        return SemanticPlan(rgb, detections, evidence, empty, empty, False)
    return plan(rgb, alpha, detections, masks, dense_people(rgb))
