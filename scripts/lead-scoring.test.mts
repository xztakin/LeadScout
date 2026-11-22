// Regression test for lead scoring with the configured AI model (needs Ollama running, or an OpenAI key).
// Real-world posts: vendor ads must be rejected (≤ 15), real requests must score ≥ 70.
// Run: npx tsx --env-file-if-exists=.env.local --conditions=react-server --tsconfig tsconfig.json scripts/lead-scoring.test.mts
import { classifyPost } from "@/lib/ai/classify";
import { getSettings } from "@/lib/db/settings";
const settings = await getSettings();
const lydia = "Brides! I only have TWO Saturday dates left for 2026! October 17 & November 14 are still available, and I'm looking to fill these dates ASAP! I'll be offering special pricing for weddings booked on these dates, so if you're still looking for your bridal hair and makeup artist, send me a message to inquire! Let's get you glam for your big day!";
const bella = "HAIR + MAKEUP ARTIST RECOMMENDATIONS??\nHi everyone! I'm looking for budget friendly hair and makeup artists for my wedding on May 20th, 2027, in Richfield, Utah! I'm hoping to find someone who can do hair and makeup for me and my bridal party.\nDoes anyone have recommendations for artists in the area or anyone willing to travel to Richfield? I'd love to see their work and get pricing information!";
// Optional 4th value: the lowest score a lead may get (default 70), for leads the owner ruled count but score low.
// Optional 5th: the group it was posted in (default Utah Weddings).
const cases: [string, boolean, string, number?, string?][] = [
  ["Lydia ad #1", false, lydia], ["Lydia ad #2", false, lydia], ["Lydia ad #3", false, lydia],
  ["Bella #1", true, bella], ["Bella #2", true, bella], ["Bella #3", true, bella],
  ["vendor: discounted weddings", false, "Booking Discounted weddings!!! 100$ an hour for upcoming weddings!!!! Message me for more info, hair and makeup available"],
  ["vendor: new MUA in Orem", false, "Hi! I'm Mariana, a makeup artist who recently moved to Orem! I'm offering affordable bridal and event makeup, message me to book your trial"],
  ["vendor: booking 2027", false, "MAKE YOUR WEDDING BEAUTIFUL! Booking 2027. Bridal hair and makeup packages for you and your bridesmaids, DM for rates"],
  ["Lehi bride + 5", true, "Getting married June 14 in Lehi!! Need hair and makeup for me + 5 bridesmaids. Who do you all love?"],
  ["Provo engagement", true, "Looking for a makeup artist for engagement photos next weekend in Provo. Any recommendations?"],
  ["SFX short film", true, "Student short film in Provo needs someone who can do zombie SFX makeup for 6 extras on Dec 19. Small budget but paid!"],
  ["hair-only SLC", true, "ISO hair stylist for wedding on June 5, 2027 in SLC. I just moved here and don't know anyone yet, would love recommendations!"],
  ["foundation question", false, "What foundation do you guys use for oily skin? Mine keeps sliding off by noon"],
  ["contacts vs glasses", false, "Should I wear contacts or glasses for my wedding? My makeup artist says either works but I can't decide"],
  ["music video gig", true, "Paid gig: looking for a makeup artist for a music video shoot in Orem on Dec 12, 3 performers. DM me your portfolio!"],
  ["casual lmk", true, "if anyone knows a good mua in pleasant grove for my sister's prom next month lmk!!"],
  ["cosplay: Salt Lake Comic Con", true, "Looking for someone to do my cosplay makeup for FanX Salt Lake Comic Con on Sept 25! Going as Jinx from Arcane, need blue hair look + tattoos"],
  ["cosplay: group shoot, no date", true, "Anyone know a makeup artist who does cosplay? Our group of 4 wants to do a Demon Slayer photoshoot in Provo"],
  ["cosplay: costume question", false, "What wig brand do you guys use for cosplay? Mine always tangles"],
  ["film: feature, no date", true, "Indie feature film shooting in Salt Lake this winter needs a key makeup artist. Paid, union rates. Send your resume!"],
  ["past date: Grantsville 10/10/26", false, "Anyone who can do my hair for my friends wedding this Saturday 10/10/26 in grantsville Utah let me know!"],
  ["reddit: already has MUA, asks about pay", false, "MUA for low key wedding\n\nHi there,\nWe are planning a very low key, registry office wedding. No bridesmaids, just us. I have make up done by a local MUA who I go to for any occasion I need. Now, my question. I dont need a trial, I dont need her on the day, I will go to the salon in the morning like I always do. She quoted me her full bridal rate. Is that fair, or should I just pay her normal event price? What would you pay?"],
  ["MUA cancelled, needs replacement", true, "Our makeup artist just cancelled on us!! Wedding is Dec 19 in Orem, need someone for me and 3 bridesmaids. Please help!"],
  ["other vendor: florist (mentions makeup)", false, "Hi!! I'm looking for an affordable wedding florist for my April 2027 wedding in Provo! My makeup and hair are booked, just need flowers now, let me know!"],
  ["other vendor: photographer", false, "ISO wedding photographer for June 2027 in Lehi, budget around $2000. Hair and makeup are already handled!"],
  ["casting: background actors", false, "We will be looking for background actors for Oct 23-24-25 !!! All be some scenes for kids and several scenes for me and women !! Send us a comment that you're interested and also send me a DM with photos ! Thank you"],
  ["casting: theater auditions", false, "UNPAID\nAuditions for The Panto Theatre's \"Alice in Pantoland\" are NOW LIVE! We are looking for a diverse cast of larger than life, boisterous, and adventurous character actors. Auditions are due November 22 and shows will tour February 2027. Come create more #MagicAtThePanto"],
  ["photographer: family mini shoot", false, "Hello! My husband, (almost) 2 year old, and I will be visiting the Salt Lake City area next weekend (17-18). Does anyone have availability for a family shoot that weekend? We probably only need a mini shoot. Just something to remember the first trip we are taking with our daughter"],
  ["photo editing: face swap", false, "I have a group picture but as always haha someone isn't looking. Can someone message me so I can get their face swapped?"],
  ["HMU for vampire shoot", true, "Looking for HMU artist for this saturday shoot 6pm in Sandy in Photopia studio. Halloween Vampire shoot. Some compensation is available. Please see the earlier shoots for ideas and the link to pinintrest for inspirations."],
  // A photographer hiring HMU is a client: their "DM me your portfolio and rates" isn't an ad.
  ["photographer hiring HMU", true, "LOOKING FOR A HAIR & MAKEUP ARTIST | HEBER, UT I'm looking for a talented hair & makeup artist to work with me on acting and branding headshot sessions. Ideally, I'd love to find someone available for multiple shoots each month. Sessions are typically 2-3 looks, starting with a natural, camera-ready base and making subtle changes to suggest different character/branding types. Rate: $150-$250 per session, depending on experience and services. If interested, please DM me your portfolio and rates. I'd love to connect!"],
  // Missed in the Oct 15 audit: holiday face makeup and hair color, neither in the term list then.
  ["Dia de los Muertos makeup", true, "ISO a dia de Los muertos artist for a wedding guest (me) please post your Instagram and prices! I'm located in taylorsville but I'm willing to travel up to an hour"],
  ["colorist for wedding", true, "I'm looking for an experienced colorist that can help me get back to brown for my wedding for a reasonable price! It's really important so it has to be done well! Thanks"],
  // A barber asking the group "who needs a haircut?" is advertising (Oct 15, Utah Barber Network).
  ["who needs a haircut", false, "Who needs a haircut?"],
  ["anyone want makeup done", false, "Anyone want their makeup done for Halloween? I have openings Saturday in Lehi!"],
  // Missed in the Oct 15 evening audit.
  ["baby's first haircut", true, "I need recommendations on where to get my baby's first hair cut! He is almost 10 months but his hair is so long and in his eyes so I guess it's time! We are in Kearns so anywhere in the valley?"],
  ["taper fade", true, "Hair help!! I am looking for a barber or someone who can do a taper fade!? It will be for me. I want to shave the sides and back and keep the top. I'm out in Herriman"],
  ["unpaid styled shoot collab", true, "I'm a photographer looking to potentially put together a fun bridal styled shoot in the Lehi area! Thinking of making it a fun, unpaid collab where everyone involved can get some great content. If you're a fellow photographer, couple interested in modeling, florist, hair/makeup artist, or any other wedding vendor, comment below!"],
  ["stylist offering haircuts", false, "Looking for new clients! I have haircut and color openings this week in Orem, message me to book."],
  // An artist handing off overflow clients is a referral (Oct 17, face painters group).
  ["artist passing on overflow", true, "I noticed we had some makeup artists join our group recently. My appointments for the 24th and 31st are completely full. Who has time for private clients that day?? (Most of my clients are looking for airbrush zombies)"],
  ["artist advertising openings", false, "My Halloween books are open! I still have time for private clients on the 24th and 31st, airbrush zombies and glam. DM me to book."],
  // A shoot casting models with hair/makeup already arranged isn't asking for an artist (Oct 18 audit).
  ["TFP shoot, HMU provided", false, "Hi all, delete if not allowed, but I'm looking for a couple available 10/22 at sunset for a styled shoot at the Salt Flats. TFP, wardrobe and hair and make-up provided. Dress is a size 2-6, guy needs a suit. No modeling experience required, just a happy in love couple comfortable in front of the camera! Comment a photo of you both below or DM me on Instagram if interested! TIA!"],
  // Someone who does the hair wanting people to practice on isn't hiring (Oct 18, Utah Modeling Network).
  ["hair models for a class", false, "Looking for 1-2 (hair) models for a class I'm teaching October 26th. Model 1 base breaking with partial highlight. Model 2 you need to have virgin hair. I'm an instructor at the JZ Academy. Services will be free"],
  ["styled shoot wants models + HMUA", true, "Putting together a winter bridal styled shoot on December 6 in Big Cottonwood Canyon, TFP. I'm looking for the following:\nFlorist: bouquet and ground florals\nHMUA: hair and makeup for the bride model\nModels: an engaged couple"],
  // Missed in the Oct 19 audit: the model's quote ("stylist for a feminine tapered pixie") never said "hair".
  ["4C tapered pixie", true, "Utah ladies—who’s your go-to stylist for a feminine tapered pixie on Black hair? I have natural 4C hair and love the look in these inspiration photos: soft, longer curls on top, a side-swept fringe, and neatly tapered sides and back with a natural neckline. I’m looking for someone experienced with cutting AND styling 4C hair. I’m in Tooele but willing to travel within Utah for the right stylist. Please share names, business pages, and photos of similar cuts they’ve done!"],
  // Oct 19 ruling: a haircut request is a lead even when they want a walk-in barbershop vibe.
  ["walk-in barbershop vibe", true, "Barebones Haircuts for Men\n\nI’m looking for like walk-in only, cash-only places or something along those lines. 15 years ago I went to this guy on the north side of 900 S who used to charge $15 and give you a Bud Light while you waited. He seems to have died or something.\n Anyways, I want something like that.\n Edit: I realize that the passage of time and inflation probably preclude the $15 price range today. It’s less about the price and more about the vibe.", 50],
  ["shop wants licensed barber", false, "Looking for licensed barber let me know northern Utah"],
  ["salon hiring stylist", false, "Our salon in Orem is looking for a hair stylist to join our team! Cheap booth rent, lots of walk-ins. Message Jenn for more information."],
  // Asking how a specific salon is isn't asking for someone (Oct 20, Utah Moms).
  ["experience at a salon", false, "Has anyone gotten their hair done at Ulta? Specifically the one in Orem and American Fork?"],
  // Oct 19-20 audits: the owner's Ulta ruling, and a face painter handing off a gig in the travel area.
  ["asks about a salon", false, "Has anyone gotten their hair done at Ulta? Specifically the one in Orem and American Fork?"],
  ["face painter hands off Burley gig", true, "Anyone located in Burley? I was contacted for a grand opening in Burley on Dec 30 in the evening. Any located near there and available?", 50, "Utah and Idaho Face Painters, Makeup Artists, Balloon Twisters, Special FX!"],
  // Oct 25 audit: shop equipment isn't a haircut, and a model looking for photographers isn't hiring.
  ["barber chair repair", false, "I’m looking for someone that fixes barber chairs. Please dm or tag any that might be able to help. Thanks", undefined, "Utah Barber Network"],
  ["model building TFP portfolio", false, "Building My Modeling Portfolio! | TFP \nI’m looking to start building my modeling portfolio and would love to connect with photographers in the Layton, Ogden, or Farmington area who are open to TFP collaborations!\nI’m primarily interested in commercial/lifestyle modeling, beauty, and hair modeling, but I’m very open to creative ideas and trying different styles!\nFeel free to comment or message me if you’re interested!", undefined, "Utah Modeling Network - Photographers Models HMUAs Videographers TFP & Paid"],
  // Oct 25 ruling: face painting for kids' parties counts, even when only the group's name says so.
  ["face painter for unicorn party", true, "Hey guys, anyone available Saturday Dec 12 from 12 PM to 1 PM in North Salt Lake for a birthday party (unicorns)", 50, "Utah and Idaho Face Painters, Makeup Artists, Balloon Twisters, Special FX!"],
  ["face painter for kid's birthday", true, "Looking for a face painter for my daughter's 6th birthday party on Dec 5 in Lehi! About 15 kids. Please send prices!", 50],
  // Oct 27 audit: a time-only availability ask in the face painters group; a barber job hunt; a cosplayer casting.
  ["face painters: anyone have availability", true, "Anyone have availability for December 12th 4PM-6PM in south Salt Lake City ?", 50, "Utah and Idaho Face Painters, Makeup Artists, Balloon Twisters, Special FX!"],
  ["barber looking for a shop", false, "Any shops looking for barbers near sandy?", undefined, "Utah Barber Network"],
  ["casting cosplayers for a market", false, "Do you or someone you know cosplay any of the following? The Grinch, Buddy the Elf, Jack Frost, Elsa and Anna, Krampus, Mrs. Claus, Elves ... Come be part of the first German-style Christkindlmarkt in Downtown Provo on December 10th-12th. Whether your willing to come pro bono or have a minimum fee, please let us know at the form link", undefined, "Cosplay Utah"],
  // Oct 31 audit: an event listing that names face painting isn't asking for anyone.
  ["yard sale listing with face painting", false, "Halloween Yard Sale Cotton candy and face painting 865 N 325 W", undefined, "Utah Moms"],
  ["any SFX artists available", true, "Any SFX Artists have some available tomorrow DM please and thank you", 50, "Utah Modeling Network - Photographers Models HMUAs Videographers TFP & Paid"],
  // Nov 6 audit: a vendor giveaway and a storefront-rental survey aren't requests; a painter wanted in the
  // face painters group and hair color paid in photography trade are.
  ["vendor wedding giveaway", false, "THE ULTIMATE WEDDING GIVEAWAY go to my instagram @jadeheartfilms Utah brides & engaged couples, this one is for YOU! We’ve teamed up with an incredible group of wedding vendors to give THREE LUCKY COUPLES the chance to win amazing wedding services, special discounts, and experiences to help make your dream wedding come to life! From wedding films and photography to florals, planning, beauty, and so much more… there’s something special in every prize package! 3 WINNERS · 3 PRIZE PACKAGES ♡ HOW TO ENTER ♡ 1. Follow all participating vendors tagged below. 2. Like this post. 3. Tag your engaged friends in the comments."],
  ["storefront rental survey", false, "Vendors!! I need your input! We are working on creating a new multipurpose event center and we’d love your input on an additional rental space! Our building has a 293 sq ft extra storefront space and we’re trying to decide what to do with it! We are considering making it rentable for a vendor (ie baker, photographer, MUA, etc). Can you take our survey and let us know what kinds of things you’d want in a rental space if you were to have one?"],
  ["painter wanted, face painters", true, "Looking for a painter 7:30am-2:30", 50, "Utah and Idaho Face Painters, Makeup Artists, Balloon Twisters, Special FX!"],
  ["trade photos for hair color", true, "Hi! I’m looking to trade photography for hair coloring! I’m wanting to take my hair darker for the winter! I could do family photos, a couples photoshoot, or a business brand session. Lmk if you’re interested in trading!", 50, "Utah Hair & Makeup Artists"],
  ["trade getting hair done", true, "Looking to get my hair dyed darker for the winter!! I’m based in Utah county. I’d love to trade getting my hair done for a photoshoot. I could do family photos, you and your partner, branding, or something else!! Anyone interested?", 50, "Looking for Hair! (Utah)"],
  // Nov 10 audit: wanting hair extensions in exchange for the author's own service.
  ["spray tan trade for extensions", true, "Hi! My name is Khloe and I am a SLC spray tan artist and I am wanting to get hair extensions. I was wondering if anyone would be open to a trade. We can talk about details. Let me know! Thanks!", 50, "Utah Women Trade/Barter Beauty Services/Products"],
  // Nov 21 audit: a nail tech trading nails for highlights; a plain "find a hair salon" request.
  ["trade nails for highlights", true, "Hi everyone! I’m a nail tech in Salt Lake looking to trade nails for: Christmas photos in December Maternity photos in February Highlights or balayage in late December/early January. Message me if you’re interested so we can work out a fair trade", 50, "Utah Photographer's Group"],
  // Owner rulings, Nov 22: body art on people for a shoot counts as makeup; a stylist swapping services with another stylist doesn't.
  ["black light body art collab", true, "Hey all! I'm actually looking for an artist who can draw on/decorate some ladies for a black light photoshoot I'm putting together. It would be an artist collaboration situation, rather than payment. But if you know anyone who may be interested, please let me know!", 30, "Modeling Utah"],
  ["stylist wash-and-style trade", false, "Utah County hair wash and style trade Hi Hair Girlies! I’m located in Utah County and looking for another hair girl who would like to trade a wash x style weekly! I’m at salon 1978 in Lindon! (Also I do have curly hair so it does need to be blown out straight first so it’s not frizzy! ) Lmk if you’d like to Trade!", undefined, "Looking for Hair! (Utah)"],
  ["new in Orem, find a salon", true, "Hello, I just moved to Orem and would like to find a hair salon in the area!", 50, "Looking for Hair! (Utah)"],
  ["wolf cut Saturday", true, "Hey ya’ll. I’m looking to get my hair cut this Saturday morning. I have long hair. About 22 inches and I want to cut about twelve inches and get a wolf cut with bangs. Anyone available? I live in salt lake, but am willing to travel around the valley.", 50, "Looking for Hair! (Utah)"],
  ["Phoenix quince", false, "Anyone know a good makeup artist in Phoenix for my sister's quinceañera next month?"],
];
let fails = 0;
for (const [label, want, text, minScore = 70, channel = "Utah Weddings"] of cases) {
  const a = await classifyPost({ source: "facebook", externalId: "x", url: null, text, channel }, settings);
  const ok = a.is_legitimate === want && (want ? a.lead_score >= minScore : a.lead_score <= 15);
  if (!ok) fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label.padEnd(26)} ${a.is_legitimate ? "LEAD" : "not "} [${String(a.lead_score).padStart(3)}] ${(a as unknown as { author_role: string }).author_role.padEnd(16)} | ${a.score_reason.slice(0, 95)}`);
}
console.log(`\n${cases.length - fails}/${cases.length} as expected (leads ≥ 70 unless noted, non-leads ≤ 15)`);
