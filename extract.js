// Runs inside the LinkedIn page. Reads what is already rendered and returns plain data.
// LinkedIn's markup has no post URNs on activity cards, so post IDs come from the
// component keys, which are base64 protobufs holding the ID as a zigzag varint.
function extractFromPage({ kind, slug }) {
  const POST_TYPES = { 0x0a: 'activity', 0x12: 'ugcPost' };
  const CARD = '[componentkey^="update-card-focus"]';
  const TEXT_BOX = '[data-testid="expandable-text-box"]';
  const COMMENT_LIST = '[data-testid*="-commentList"]';

  const decodeKey = (key) => {
    try {
      const bytes = [...atob(key.replace(/-/g, '+').replace(/_/g, '/'))].map((c) => c.charCodeAt(0));
      const type = POST_TYPES[bytes[0]];
      if (!type || bytes[2] !== 0x08) return null;
      let value = 0n;
      let shift = 0n;
      for (let i = 3; i < bytes.length; i++) {
        value |= BigInt(bytes[i] & 0x7f) << shift;
        shift += 7n;
        if (!(bytes[i] & 0x80)) break;
      }
      return { type, id: (value >> 1n).toString() };
    } catch {
      return null;
    }
  };

  const timeFromId = (id) => Number(BigInt(id) >> 22n);
  const lines = (el) => (el.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const cleanName = (name) => (name || '').replace(/\s+(Verified|Premium|\d(st|nd|rd|th)\b).*$/, '');
  const encode = (value) => encodeURIComponent(value).replace(/\(/g, '%28').replace(/\)/g, '%29');
  const postUrl = (type, id) => `https://www.linkedin.com/feed/update/urn:li:${type}:${id}/`;

  const cardInfo = (card) => {
    const all = lines(card);
    const start = all[0] === 'Feed post' ? 1 : 0;
    const header = /\s(reposted this|commented|replied)( on this)?$/i.test(all[start] || '') ? all[start] : null;
    return {
      header,
      author: cleanName(header ? all[start + 1] : all[start]),
      relative: (all.find((s) => /^\d+(s|m|h|d|w|mo|yr)\b/.test(s)) || '').split('•')[0].trim(),
    };
  };

  // The full text is already in the page. Only the "… more" button label has to go.
  const fullText = (box) => {
    const label = box.querySelector('[data-testid="expandable-text-button"]')?.innerText ?? '';
    const text = box.innerText;
    return (label && text.endsWith(label) ? text.slice(0, -label.length) : text).trim();
  };

  const postBoxes = (card) => [...card.querySelectorAll(TEXT_BOX)].filter((box) => !box.closest(COMMENT_LIST));

  const postText = (card) => postBoxes(card).map(fullText).filter(Boolean).join('\n\n');

  // Links stay as {text, href} so the feed can link the same words. LinkedIn sends some
  // external links through a warning page, so those go straight to the destination.
  const linkTarget = (anchor) => {
    try {
      const url = new URL(anchor.getAttribute('href'), location.href);
      const target = url.pathname.startsWith('/safety/go') && url.searchParams.get('url');
      const final = target ? new URL(target) : url;
      return /^https?:$/.test(final.protocol) ? final.href : null;
    } catch {
      return null;
    }
  };

  const boxLinks = (boxes) =>
    boxes.flatMap((box) => [...box.querySelectorAll('a[href]')])
      .map((anchor) => ({ text: anchor.innerText.trim(), href: linkTarget(anchor) }))
      .filter((link) => link.text && link.href);

  // One image per post. Post images say "View image" in their alt text. Link and video
  // thumbnails have no alt text, so they are told apart from small avatars by size.
  const postImage = (card) => {
    const images = [...card.querySelectorAll('img')].filter((img) => !img.closest(COMMENT_LIST));
    const source = (img) => img.currentSrc || img.src;
    const candidates = [
      ...images.filter((img) => /^View (\w+ )?image\b/i.test(img.alt)).map(source),
      card.querySelector('video')?.poster,
      ...images.filter((img) => !img.alt && img.naturalWidth >= 120).map(source),
    ];
    return candidates.find((src) => /^https:\/\/[^/]+\.licdn\.com\//.test(src ?? '')) ?? null;
  };

  const extractPosts = () =>
    [...document.querySelectorAll(CARD)].map((card) => {
      const info = cardInfo(card);
      // A post with more than one text block shares another post: its own words come first.
      const [ownBox, ...sharedBoxes] = postBoxes(card);
      const keyEl = card.querySelector('[componentkey*="-replaceableCommentTools"]');
      const decoded = keyEl ? decodeKey(keyEl.getAttribute('componentkey').split('-replaceableCommentTools')[0]) : null;
      return {
        kind: 'post',
        id: decoded ? `${decoded.type}:${decoded.id}` : null,
        time: decoded ? timeFromId(decoded.id) : null,
        repost: /reposted this/i.test(info.header || ''),
        author: info.author,
        relative: info.relative,
        text: ownBox ? fullText(ownBox) : '',
        links: ownBox ? boxLinks([ownBox]) : [],
        sharedText: sharedBoxes.map(fullText).filter(Boolean).join('\n\n'),
        sharedLinks: boxLinks(sharedBoxes),
        imageUrl: postImage(card),
        url: decoded ? postUrl(decoded.type, decoded.id) : null,
      };
    });

  const extractComments = () => {
    const items = [];
    for (const list of document.querySelectorAll(COMMENT_LIST)) {
      const card = list.closest(CARD);
      const comments = [...list.querySelectorAll('[componentkey^="replaceableComment_urn"]')].map((el) => {
        const urn = el.getAttribute('componentkey').replace('replaceableComment_', '');
        const match = urn.match(/comment:\((\w+):(\d+),(\d+)\)/);
        return match && { el, urn, type: match[1], postId: match[2], id: match[3] };
      }).filter(Boolean);

      comments.forEach((comment, index) => {
        const link = comment.el.querySelector('a[href*="/in/"]');
        const author = link ? decodeURIComponent(link.getAttribute('href').split('/in/')[1].split(/[/?]/)[0]) : '';
        if (author.toLowerCase() !== slug.toLowerCase()) return;

        const parent = index > 0 ? comments[0] : null;
        const query = parent
          ? `commentUrn=${encode(parent.urn)}&replyUrn=${encode(comment.urn)}`
          : `commentUrn=${encode(comment.urn)}`;
        const info = lines(comment.el);
        const box = comment.el.querySelector(TEXT_BOX);
        const context = card ? cardInfo(card) : null;

        items.push({
          kind: 'comment',
          id: `comment:${comment.id}`,
          time: timeFromId(comment.id),
          isReply: Boolean(parent),
          author: cleanName(info[0]),
          relative: (info.find((s) => /^\d+(s|m|h|d|w|mo|yr)\b/.test(s)) || '').split('•')[0].trim(),
          text: box ? fullText(box) : '',
          links: box ? boxLinks([box]) : [],
          postAuthor: context ? context.author : '',
          postText: card ? postText(card) : '',
          url: `${postUrl(comment.type, comment.postId)}?${query}`,
        });
      });
    }
    return items;
  };

  return kind === 'post' ? extractPosts() : extractComments();
}

module.exports = { extractFromPage };
