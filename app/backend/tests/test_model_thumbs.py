"""The pictures of a model's DS collection and of its datasets (v1.185.0)."""
from __future__ import annotations

import base64
import io
import json
import zipfile

import config
import ds_assets
import ds_thumbs
from PIL import Image
from tests.test_model_store import ModelApiCase


def picture(size=(300, 120), colour=(200, 30, 30), fmt="PNG") -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, colour).save(out, fmt)
    return out.getvalue()


def size_of(text: str) -> tuple[int, int]:
    return Image.open(io.BytesIO(base64.b64decode(text))).size


def avatars(zip_path) -> dict:
    with zipfile.ZipFile(zip_path) as z:
        data = json.loads(z.read("datasetCollection.json"))
    return {
        "collection": data["AvatarImage"], "datasets": [d["AvatarImage"] for d in data["ObjectDetectionArchiveDatasets"]],
        "classes": {v["Name"]: v["AvatarImage"] for v in data["ObjectDetectionLabelDefinitions"].values()},
    }


class MakeTests(ModelApiCase):
    def test_any_picture_is_cut_to_the_shape_of_a_ds_thumbnail(self) -> None:
        self.assertEqual(size_of(ds_thumbs.make(picture((500, 100)), "collection")), (109, 72))
        self.assertEqual(size_of(ds_thumbs.make(picture((100, 500), fmt="JPEG"), "dataset")), (200, 200))

    def test_a_transparent_logo_goes_on_white(self) -> None:
        out = io.BytesIO()
        Image.new("RGBA", (50, 50), (0, 0, 0, 0)).save(out, "PNG")
        px = Image.open(io.BytesIO(base64.b64decode(ds_thumbs.make(out.getvalue(), "collection")))).getpixel((5, 5))
        self.assertEqual(px, (255, 255, 255))

    def test_the_endpoint_answers_and_refuses_what_is_not_a_picture(self) -> None:
        ok = self.client.post("/api/models/thumbnail/dataset", content=picture())
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(size_of(ok.json()["thumb"]), (200, 200))
        self.assertEqual(self.client.post("/api/models/thumbnail/dataset", content=b"not a picture").status_code, 422)
        self.assertEqual(self.client.post("/api/models/thumbnail/other", content=picture()).status_code, 422)
        self.assertEqual(self.client.get("/api/models/thumbnail-default/collection").content, base64.b64decode(ds_assets.AVATAR_PNG))


class SaveAndBuildTests(ModelApiCase):
    def thumbs(self):
        return (
            self.client.post("/api/models/thumbnail/collection", content=picture()).json()["thumb"],
            self.client.post("/api/models/thumbnail/dataset", content=picture(colour=(10, 200, 10))).json()["thumb"],
        )

    def test_pictures_are_saved_with_the_model_and_written_into_the_build(self) -> None:
        coll, ds = self.thumbs()
        r = self.create(thumb=coll, datasets=[{**self.pins()[0], "thumb": ds}, self.pins()[1]])
        self.assertEqual(r.status_code, 201, r.text)
        m = r.json()
        self.assertEqual(m["thumb"], coll)
        self.assertEqual(m["datasets"][0]["thumb"], ds)
        self.assertNotIn("thumb", {k for k, v in m["datasets"][1].items() if v})
        b = self.client.post(f"/api/models/{m['id']}/build").json()
        got = avatars(config.DATA_DIR / b["zip"])
        self.assertEqual(got["collection"], coll)
        self.assertEqual(got["datasets"], [ds, ds_assets.AVATAR_JPEG])  # the dataset without one keeps the placeholder

    def test_without_pictures_the_file_is_what_it_was(self) -> None:
        m = self.create().json()
        got = avatars(config.DATA_DIR / self.client.post(f"/api/models/{m['id']}/build").json()["zip"])
        self.assertEqual(got["collection"], ds_assets.AVATAR_PNG)
        self.assertEqual(got["datasets"], [ds_assets.AVATAR_JPEG, ds_assets.AVATAR_JPEG])
        self.assertEqual(set(got["classes"].values()), {ds_assets.AVATAR_PNG})

    def test_update_changes_resets_or_keeps_the_collection_picture(self) -> None:
        coll, _ = self.thumbs()
        m = self.create(thumb=coll).json()
        keep = self.client.put(f"/api/models/{m['id']}", json={"name": "Renamed"}).json()
        self.assertEqual(keep["thumb"], coll)
        reset = self.client.put(f"/api/models/{m['id']}", json={"thumb": ""}).json()
        self.assertEqual(reset["thumb"], "")
        self.assertFalse(self.client.get("/api/models").json()["models"][0]["has_thumb"])

    def test_a_stored_picture_of_the_wrong_size_is_cut_and_rubbish_is_refused(self) -> None:
        big = base64.b64encode(picture((640, 480))).decode()
        m = self.create(thumb=big).json()
        self.assertEqual(size_of(m["thumb"]), (109, 72))
        self.assertEqual(self.create("Other", thumb="@@@").status_code, 422)


class ClassPictureTests(ModelApiCase):
    def pic(self) -> str:
        return self.client.post("/api/models/thumbnail/collection", content=picture(colour=(0, 0, 200))).json()["thumb"]

    def test_class_pictures_are_written_and_survive_changing_the_datasets(self) -> None:
        pic = self.pic()
        m = self.create(class_thumbs={"camA-OK": pic}).json()
        self.assertEqual(m["class_thumbs"], {"cama-ok": pic})
        got = avatars(config.DATA_DIR / self.client.post(f"/api/models/{m['id']}/build").json()["zip"])
        self.assertEqual(got["classes"]["camA-OK"], pic)
        self.assertEqual(got["classes"]["camA-NG"], ds_assets.AVATAR_PNG)
        # the datasets change (camA leaves): the picture stays with the model and is there again when the class comes back
        only_b = self.client.put(f"/api/models/{m['id']}", json={"datasets": [self.pins()[1]]}).json()
        self.assertEqual(only_b["class_thumbs"], {"cama-ok": pic})
        both = self.client.put(f"/api/models/{m['id']}", json={"datasets": self.pins()}).json()
        self.assertEqual(both["class_thumbs"], {"cama-ok": pic})
        self.assertEqual(self.client.put(f"/api/models/{m['id']}", json={"class_thumbs": {}}).json()["class_thumbs"], {})

    def test_a_bad_class_picture_is_refused(self) -> None:
        self.assertEqual(self.create(class_thumbs={"camA-OK": "@@@"}).status_code, 422)
