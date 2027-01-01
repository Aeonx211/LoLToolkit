"""python -m data_layer: save the newest patch's items if there is one, and list what that patch changed."""

from . import DataDragon, ItemDB, load_settings


def main():
    settings = load_settings()
    db = ItemDB(settings.items_path, DataDragon(settings.cache_dir))
    print(f"{'Saved new patch' if db.refresh() else 'Already up to date:'} {db.version}, {len(db.items())} items")
    for name, before, after in db.changes().values():
        print(f"\n{name}\n  before: {before or 'not in the game'}\n  now:    {after or 'removed'}")


if __name__ == "__main__":
    main()
