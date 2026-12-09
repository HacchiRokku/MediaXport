SITE_HOSTS: dict[str, list[str]] = {
    "youtube": ["youtube.com", "youtu.be", "music.youtube.com", "m.youtube.com"],
    "facebook": ["facebook.com", "fb.com", "fb.watch", "m.facebook.com"],
    "instagram": ["instagram.com", "instagr.am"],
    "twitter": ["x.com", "twitter.com", "mobile.twitter.com"],
    "reddit": ["reddit.com", "old.reddit.com", "new.reddit.com", "sh.reddit.com", "redd.it", "v.redd.it"],
    "threads": ["threads.net", "threads.com"],
    "tiktok": ["tiktok.com", "vm.tiktok.com", "vt.tiktok.com", "m.tiktok.com"],
    "pixiv": ["pixiv.net", "pixiv.me"],
}

COOKIE_DOMAINS: dict[str, list[str]] = {
    "youtube": ["youtube.com", "google.com"],
    "facebook": ["facebook.com", "fb.com"],
    "instagram": ["instagram.com"],
    "twitter": ["x.com", "twitter.com"],
    "reddit": ["reddit.com", "redd.it"],
    "threads": ["threads.net", "threads.com", "instagram.com", "facebook.com"],
    "tiktok": ["tiktok.com"],
    "pixiv": ["pixiv.net"],
}

SITE_FORMATS: dict[str, set[str]] = {
    "youtube": {"mp4", "mp3"},
    "facebook": {"media"},
    "instagram": {"media"},
    "twitter": {"media"},
    "reddit": {"media"},
    "threads": {"media"},
    "tiktok": {"media"},
    "pixiv": {"media"},
}
