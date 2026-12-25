/* Article figures — makes every `.article-figure` inspectable: hover zooms the
   image and shows an "Inspect" button; click (or Enter / Space) opens it in
   the shared image viewer (js/lightbox.js).

   Two modes, picked per figure by where it is (one page can have both, e.g.
   a case study with a gallery section):
   - In a case study / article: one image at a time (no prev / next or
     counter), so the reader returns to the text between images.
   - Inside `.overview-gallery`: prev / next, arrow keys, swipe and a
     counter, stepping through that gallery's figures in page order.

   Markup (the script adds the button and hint, so without JS it's still a
   normal image with a caption):

     <figure class="article-figure">
       <img src="images/shot.png" alt="What the image shows" loading="lazy" />
       <figcaption>Caption shown under the image and in the viewer.</figcaption>
     </figure>

   Optional: data-full="images/shot-large.png" on the <img> opens a larger file
   in the viewer than the one shown in the article.

   Video works the same way; give it a poster, a description in aria-label,
   and `controls` (used only without JS — the script takes them off, plays it
   muted on a loop while it's on screen, and leaves it paused with reduced
   motion):

     <figure class="article-figure">
       <video poster="images/clip.jpg" aria-label="What the video shows"
              muted loop playsinline preload="none" controls>
         <source src="images/clip.webm" type="video/webm" />
         <source src="images/clip.mp4" type="video/mp4" />
       </video>
       <figcaption>Caption.</figcaption>
     </figure>

   Load with `defer`, after js/lightbox.js. */
(function () {
  var figures = document.querySelectorAll('.article-figure');
  if (!figures.length || !window.Lightbox) return;

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var pageName = document.title.replace(/^dan\.dsgns - /, '');
  // One viewer per group: figures outside galleries share a single-image
  // viewer; each .overview-gallery gets its own browsing viewer.
  var groups = [];
  var videos = [];

  function groupFor(figure) {
    var gallery = figure.closest('.overview-gallery');
    for (var g = 0; g < groups.length; g++) {
      if (groups[g].gallery === gallery) return groups[g];
    }
    var group = { gallery: gallery, browse: !!gallery, images: [], buttons: [], viewer: null };
    groups.push(group);
    return group;
  }

  Array.prototype.forEach.call(figures, function (figure) {
    var media = figure.querySelector('img, video');
    if (!media) return;
    var isVideo = media.tagName === 'VIDEO';
    var cap = figure.querySelector('figcaption');
    var group = groupFor(figure);
    var images = group.images;
    var i = images.length;
    var alt = isVideo ? (media.getAttribute('aria-label') || '') : media.alt;

    if (isVideo) {
      images.push({
        src: media.getAttribute('poster') || '',
        alt: alt,
        caption: cap ? cap.textContent.trim() : '',
        video: Array.prototype.map.call(media.querySelectorAll('source'), function (s) {
          return { src: s.getAttribute('src'), type: s.getAttribute('type') };
        })
      });
      // Inside a button it must not have its own controls
      media.removeAttribute('controls');
      media.muted = true;
      media.loop = true;
      media.playsInline = true;
      videos.push(media);
    } else {
      images.push({
        src: media.getAttribute('data-full') || media.currentSrc || media.src,
        alt: alt,
        caption: cap ? cap.textContent.trim() : ''
      });
    }

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'article-figure-media';
    btn.setAttribute('aria-label', 'Inspect ' + (isVideo ? 'video' : 'image') + (alt ? ': ' + alt : ''));
    media.classList.add('media-img');
    media.parentNode.insertBefore(btn, media);
    btn.appendChild(media);

    var hint = document.createElement('span');
    hint.className = 'button-compact media-hint';
    hint.setAttribute('aria-hidden', 'true');
    hint.innerHTML = 'Inspect' + Lightbox.EXPAND_ICON;
    btn.appendChild(hint);

    btn.addEventListener('click', function () { group.viewer.open(i); });
    group.buttons.push(btn);
  });

  // Videos play only while on screen (and never with reduced motion)
  function play(v) {
    var p = v.play();
    if (p && p.catch) p.catch(function () {});
  }
  if (videos.length && !reduceMotion) {
    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (e.isIntersecting) play(e.target); else e.target.pause();
        });
      }, { threshold: 0.25 });
      videos.forEach(function (v) { io.observe(v); });
    } else {
      videos.forEach(play);
    }
  }

  groups.forEach(function (group) {
    group.viewer = Lightbox({
      label: (group.browse ? pageName + ' gallery' : 'Article images') + ' — image viewer',
      title: document.title,
      images: group.images,
      returnFocus: function (i) { return group.buttons[i]; },
      browse: group.browse
    });
  });
})();
