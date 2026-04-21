/**
 * Google Calendar add-on: copy the opened event to a secondary calendar (personal copy,
 * Meet link preserved in description) and decline your RSVP on the original.
 *
 * Set DESTINATION_CALENDAR_ID in Apps Script: Project Settings → Script properties (see README).
 * Optional: DECLINE_COMMENT — attendee response note on decline (see README).
 */

/**
 * @returns {string}
 */
function getDestinationCalendarId() {
  var id = PropertiesService.getScriptProperties().getProperty('DESTINATION_CALENDAR_ID');
  if (id && String(id).trim()) return String(id).trim();
  throw new Error('Set the DESTINATION_CALENDAR_ID script property (see README).');
}

/**
 * @param {Object} e Add-on event object
 * @returns {Object<string, string>}
 */
function getActionParameters_(e) {
  var raw =
    (e.commonEventObject && e.commonEventObject.parameters) || e.parameters || {};
  var out = {};
  for (var k in raw) {
    if (Object.prototype.hasOwnProperty.call(raw, k)) {
      var v = raw[k];
      out[k] = Array.isArray(v) ? String(v[0] != null ? v[0] : '') : String(v);
    }
  }
  return out;
}

/**
 * Rejects empty, oversized, or control-character IDs from card action parameters.
 *
 * @param {string} label
 * @param {string} value
 * @returns {string}
 */
function assertSafeId_(label, value) {
  var s = value != null ? String(value).trim() : '';
  if (!s) throw new Error('Missing ' + label + '.');
  if (s.length > 1024) throw new Error('Invalid ' + label + '.');
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s)) throw new Error('Invalid ' + label + '.');
  return s;
}

/**
 * Optional `attendees[].comment` for decline PATCH from script property DECLINE_COMMENT.
 *
 * @returns {string|null}
 */
function getOptionalDeclineComment_() {
  var raw = PropertiesService.getScriptProperties().getProperty('DECLINE_COMMENT');
  if (raw == null) return null;
  var s = String(raw).trim();
  if (!s) return null;
  s = s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  if (!s) return null;
  if (s.length > 2000) s = s.substring(0, 2000);
  return s;
}

/**
 * @param {GoogleAppsScript.Calendar.Schema.Event} event
 * @returns {string|null}
 */
function extractMeetUrl_(event) {
  if (event.hangoutLink) return event.hangoutLink;
  var cd = event.conferenceData;
  if (!cd || !cd.entryPoints || !cd.entryPoints.length) return null;
  for (var i = 0; i < cd.entryPoints.length; i++) {
    var ep = cd.entryPoints[i];
    if (ep.entryPointType === 'video' && ep.uri) return ep.uri;
  }
  return null;
}

/**
 * @param {GoogleAppsScript.Calendar.Schema.Event} event
 * @returns {GoogleAppsScript.Calendar.Schema.Event}
 */
function buildPersonalCopyPayload_(event) {
  var meetUrl = extractMeetUrl_(event);
  var description = event.description ? String(event.description) : '';
  if (meetUrl && description.indexOf(meetUrl) === -1) {
    description = description
      ? description + '\n\nGoogle Meet: ' + meetUrl
      : 'Google Meet: ' + meetUrl;
  }

  /** @type {GoogleAppsScript.Calendar.Schema.Event} */
  var body = {
    summary: event.summary,
    start: event.start,
    end: event.end,
    description: description,
  };
  if (event.location) body.location = event.location;
  if (event.reminders) body.reminders = event.reminders;
  return body;
}

/**
 * @param {Object} e
 * @returns {Card|Card[]}
 */
function onEventOpen(e) {
  var noEventCard = CardService.newCardBuilder()
    .setHeader(CardService.newCardHeader().setTitle('No event selected'))
    .addSection(
      CardService.newCardSection().addWidget(
        CardService.newTextParagraph().setText('Open a calendar event, then open this add-on again.')
      )
    )
    .build();

  if (!e || !e.calendar || !e.calendar.id || !e.calendar.calendarId) {
    return [noEventCard];
  }

  try {
    var calId = e.calendar.calendarId;
    var evId = e.calendar.id;
    var event = Calendar.Events.get(calId, evId);
    var title = event.summary || 'Untitled';
    var timeLabel = formatEventTimeLabel_(event);

    var card = CardService.newCardBuilder()
      .setHeader(CardService.newCardHeader().setTitle('Copy & decline'))
      .addSection(
        CardService.newCardSection()
          .addWidget(
            CardService.newTextParagraph().setText(
              'Copy this event to your secondary calendar (script property), keep the same Meet link in the description, then set your RSVP to declined on this calendar. Optional script property DECLINE_COMMENT adds a note organizers can see on your decline.'
            )
          )
          .addWidget(
            CardService.newTextParagraph().setText('Event: ' + title + '\n' + timeLabel)
          )
          .addWidget(
            CardService.newButtonSet().addButton(
              CardService.newTextButton()
                .setText('Copy to secondary & decline here')
                .setOnClickAction(
                  CardService.newAction()
                    .setFunctionName('copyEventToSecondaryAndDecline')
                    .setParameters({
                      calendarId: String(calId),
                      eventId: String(evId),
                    })
                )
            )
          )
      )
      .build();
    return [card];
  } catch (err) {
    var msg = truncateError_(err);
    console.error('onEventOpen failed: ' + msg);
    return [
      CardService.newCardBuilder()
        .setHeader(CardService.newCardHeader().setTitle('Could not load event'))
        .addSection(
          CardService.newCardSection().addWidget(
            CardService.newTextParagraph().setText(
              'Could not read this event. Try again or check permissions.'
            )
          )
        )
        .build(),
    ];
  }
}

/**
 * @param {GoogleAppsScript.Calendar.Schema.Event} event
 * @returns {string}
 */
function formatEventTimeLabel_(event) {
  var s = event.start;
  if (!s) return '';
  if (s.date) {
    var e = event.end && event.end.date ? event.end.date : s.date;
    return 'All-day: ' + s.date + (e && e !== s.date ? ' – ' + e : '');
  }
  if (s.dateTime) {
    return new Date(s.dateTime).toString();
  }
  return '';
}

/**
 * @param {*} err
 * @returns {string}
 */
function truncateError_(err) {
  var snippet = err && err.message ? String(err.message) : String(err);
  if (snippet.length > 200) snippet = snippet.substring(0, 200) + '…';
  return snippet;
}

/**
 * @param {Object} e
 * @returns {ActionResponse}
 */
function copyEventToSecondaryAndDecline(e) {
  var params = getActionParameters_(e);
  var sourceCalendarId;
  var eventId;

  try {
    sourceCalendarId = assertSafeId_('calendar id', params.calendarId);
    eventId = assertSafeId_('event id', params.eventId);

    var destCalendarId = getDestinationCalendarId();
    if (sourceCalendarId === destCalendarId) {
      return CardService.newActionResponseBuilder()
        .setNotification(
          CardService.newNotification().setText(
            'Source and destination calendar are the same. Set DESTINATION_CALENDAR_ID to another calendar.'
          )
        )
        .build();
    }

    var event = Calendar.Events.get(sourceCalendarId, eventId);
    if (!event) throw new Error('Event not found.');

    var insertBody = buildPersonalCopyPayload_(event);
    Calendar.Events.insert(insertBody, destCalendarId, { sendUpdates: 'none' });

    var declined = declineOnPrimary_(sourceCalendarId, eventId);
    var note = 'Copied to secondary calendar.';
    if (!declined) {
      note +=
        ' Could not set your RSVP to declined (no attendee list or you are not listed as an attendee).';
    }

    return CardService.newActionResponseBuilder()
      .setNotification(CardService.newNotification().setText(note))
      .build();
  } catch (err) {
    var snippet = truncateError_(err);
    console.error('copyEventToSecondaryAndDecline failed: ' + snippet);
    return CardService.newActionResponseBuilder()
      .setNotification(
        CardService.newNotification().setText(
          'Something went wrong. Check script properties and calendar permissions.'
        )
      )
      .build();
  }
}

/**
 * Sets the current user's attendee entry to declined when possible.
 *
 * @param {string} calendarId
 * @param {string} eventId
 * @returns {boolean} true if a patch was applied
 */
function declineOnPrimary_(calendarId, eventId) {
  var event = Calendar.Events.get(calendarId, eventId);
  var declineComment = getOptionalDeclineComment_();
  var userEmail = Session.getActiveUser().getEmail().toLowerCase();
  var attendees = event.attendees;
  if (!attendees || !attendees.length) {
    return false;
  }
  var updated = [];
  var changed = false;
  for (var i = 0; i < attendees.length; i++) {
    var a = attendees[i];
    var isSelf = a.self === true;
    var emailMatch = a.email && a.email.toLowerCase() === userEmail;
    if (isSelf || emailMatch) {
      updated.push(shallowCopyAttendeeDeclined_(a, declineComment));
      changed = true;
    } else {
      updated.push(a);
    }
  }
  if (!changed) {
    return false;
  }
  Calendar.Events.patch(
    { attendees: updated },
    calendarId,
    eventId,
    { sendUpdates: 'none' }
  );
  return true;
}

/**
 * @param {GoogleAppsScript.Calendar.Schema.EventAttendee} a
 * @param {string|null|undefined} optionalComment
 * @returns {GoogleAppsScript.Calendar.Schema.EventAttendee}
 */
function shallowCopyAttendeeDeclined_(a, optionalComment) {
  var o = JSON.parse(JSON.stringify(a));
  o.responseStatus = 'declined';
  if (optionalComment != null && optionalComment !== '') {
    o.comment = optionalComment;
  }
  return o;
}
