# Roam feature guide

[Open Roam](https://roam-city-rides.vercel.app) · [Open the driver dashboard](https://roam-city-rides.vercel.app/#driver) · [Open Roam Admin](https://roam-fleet-admin.vercel.app)

## Driver verification

1. Sign in under **Driver** and open **Documents**. Submit your CNIC, driving licence and vehicle registration separately. Each upload accepts one PDF or up to two JPG or PNG images. The total limit per document is 2.5 MiB after photo resizing.
2. Open **Driver documents** in Roam Admin. Inspect each page before choosing **Approve** or **Reject**. Include a reason when rejecting a document. Verification staff can review pending submissions. The owner can also inspect prior decisions.
3. Open **Documents** again for the current status. Drivers can resubmit rejected documents. The dashboard shows a verified status after all three are approved. A car or plate change requires new vehicle proof. A driver can continue to receive rides throughout review unless an admin separately suspends the account.

This is a manual review by the fleet. Roam does not check a national registry, verify expiry automatically or scan PDFs for malware. Use a trusted PDF viewer, keep downloaded files private and delete local copies after review. Never send identity documents through chat, support or a driver report.

The service validates upload sizes and file signatures and uses a separate AES-256-GCM key for each encrypted document. Private Vercel Blob stores the files outside the dispatch queue. Their keys are in the private account record. Keep both stores and their backups restricted. A person who obtains unrestricted access to both can decrypt files. Protect the storage token, limit staff access and set a retention policy before collecting real identity documents. Changing a vehicle or replacing a rejected document removes its key from the current account record and attempts to delete the previous file. Backups have a separate retention period.

## Booking options

Choose the service under **Where to?** or change it when reviewing a fare. Each option has its own confirmation. The original **Ride** remains the default.

- **Ride → Split fare** appears at checkout with two or more riders. Each passenger can pay by wallet, cash or a combination. The booker covers earlier debts, the tip and any unpaid balance. Use **My rides → History → Pay a fare share** for a passenger wallet code.
- **Bid fare** lets riders offer 80–120% of the regular fare before taxes. Drivers see net earnings and can accept or counter within the same range. Each counteroffer has a separate countdown, initially 60 seconds. The driver must still be available when the rider accepts.
- **Carpool** matches two signed-in bookings, publicly or by a single-use private invitation. Choose **Join a carpool** to browse or enter a code. Each booking receives 20% off its own ride fare. Both groups must fit in one vehicle. Each group has its own payment and end OTP.
- **Hourly** reserves a vehicle for 1–9 whole hours. The quote uses the category’s per-minute rate for the reserved time plus base fare, planned distance and applicable charges. The clock starts at trip start.
- **Parcel** sends an envelope, small bag or small box at the normal route fare. Only the assigned driver gets the recipient’s contact information. Share the end OTP privately with the recipient once they confirm delivery.

## Roam Bus

- **Roam Admin → Bus routes → Add bus driver** creates a dedicated driver account. Enter a name, email and password. The driver signs in under **Driver** to see assigned buses, tickets and history. The account does not receive regular ride offers. You can also choose **Bus driver** under **Accounts → Register driver**. Existing ride drivers can still operate scheduled buses.
- **Roam Admin → Bus routes → New departure** starts with an empty timetable. Enter the city and route, date and departure time in Pakistan time, capacity and cash fare per seat. Add stops in travel order, starting at 0 minutes. For a bus leaving at 8 am with the next stop at 8.15 am and the last at 8.40 am, enter 0, 15 and 40. Add a map pin for each stop to enable GPS pickup estimates. Choose a registered driver, enter the bus plate and select **Publish departure**. Use **Duplicate** to schedule another trip.
- **Rider → Bus** lists published departures. Pick two stops in order, select up to six numbered seats, sign in and confirm. Open **My rides → Bus tickets** for the boarding code, current stop and past tickets. Pay the full per-seat fare in cash when boarding. Cancel free before the scheduled pickup while the ticket is still unused.
- **Driver → Bus departures** shows your schedule and passenger list. While parked, choose **Start boarding**, then **Check ticket** at each pickup. Enter the rider’s six-digit code, collect the displayed cash total and confirm. Mark each arrival only after checking everyone at the previous stop. The final arrival closes the journey. Regular ride requests resume for online ride drivers.
- **Share bus location** is available on an assigned departure from 30 minutes before departure. Enable it while parked, allow GPS and keep the driver dashboard visible. **Stop bus location** ends sharing. A trip ends sharing automatically at the last stop.
- **My rides → Bus tickets** shows live bus locations on active tickets. Select a ticket for the pickup estimate in Pakistan time. The estimate uses GPS and scheduled intervals between stops. If the latest position is a minute old, the marker disappears and the ticket falls back to reported stop progress or the timetable. Only the driver or fleet owner can mark a stop reached.

## Riders

- **Change destination or stops** opens after driver acceptance. Review the updated quote and send the proposed route to the driver. Until the driver accepts, both parties keep the existing itinerary and fare. The pickup and reached stops cannot be edited.
- **Repeat ride** appears when a signed-in rider schedules a pickup. Choose Daily or Weekly and review the full series within the next 30 days. Each ride has its own payment. **My rides → Upcoming repeat rides** lets you cancel one future pickup or all remaining dates.

- **Block driver** and **Report driver** are on assigned trips and on individual receipts in **My rides → History**. A block takes effect for future matching, including stale offers. It leaves the active trip, safety tools, receipts and fares intact. A report goes to **Driver reports** in Roam Admin. Sending a report does not automatically block the driver or suspend the account.
- After a completed ride, choose one to five stars and **Save rating**. Use **My rides → History** to see your average and count or open a receipt to view the driver’s average and edit your rating. Visible scores refresh automatically. Both roles start at 5.0 with zero ratings until the first review.
- **My rides → History → Favourite drivers, blocks & reports** lists favourites, blocks and private report outcomes. Unblocking restores eligibility for future requests. Use Emergency SOS for immediate danger.
- **Driver preferences** at confirmation can prioritize favourite drivers or the nearest available driver sharing GPS. Other eligible drivers get access after 30 seconds or a rejection. Without eligible location data, nearby priority falls back to everyone immediately. The women-only filter is based on voluntary driver self-identification and stays active for the entire search.
- Scheduled bookings can start matching 15 minutes before pickup. Turn off automatic dispatch to offer the booking immediately. Drivers still need to accept. Fare comparison uses the selected category, route and applicable pickup rates. Intercity routes within Pakistan use the existing estimated 483 km route limit.
- **Ride tools** includes monthly expenses, CSV export and a read-only offline history copy on this device. Save it only on a trusted device. Reconnect for live actions. **Print / Save PDF** uses the browser print dialog. The reimbursement calculator remains available for ordinary receipts. Choose split payments during booking to settle passenger shares directly.
- **Family & corporate groups** use one-time invitations. Only the owner can allocate an allowance to a member, subject to a configured per-transfer limit. Members keep separate balances. There is no open-ended permission to spend another member’s balance.
- The language control provides English and Urdu for key rider flows and selected driver controls. Some secondary screens, admin controls, user content and service messages remain in their original language.

## Drivers

- While safely parked during an active trip, open **Find next ride**. Accept one eligible pickup. A rider can cancel free or the driver can release it while the current trip continues. Contact and the cancellation clock start when Roam promotes the reservation after completion.
- On a shared ride, **Switch to** opens the other booking. Arrival and start apply to both. Check that everyone is ready before starting. Verify each booking’s end OTP and settle each receipt separately.

- **My vehicles** lets a driver register multiple vehicles and switch between rides. The active plate determines which registration proof is shown in **Documents**. Each vehicle keeps its own review status. Earnings and trip history stay with the driver.
- When a rider requests a change, check the revised route and net earnings while safely parked. Select **Accept change** or **Decline change**. Reopen directions after accepting.

- An online driver stays available to dispatch when switching tabs, switching to Rider or closing the dashboard. The optional inactivity timer gives a reminder. **Go offline** stops new assignments across open sessions. **Sign out** ends this browser’s driver session. Check for confirmation, especially on shared devices. Browser background limits may delay sounds or display updates.
- **Driver → Requests → Background ride alerts → Enable** lets this signed-in browser receive notifications about requests, offers and assignments while you’re online, including with Roam closed. Allow notifications. On iOS or iPadOS 16.4 or later, first add Roam to the Home Screen and open it from there. Alerts omit passenger and route details. **Mute ride sounds** keeps visual alerts. The device and browser can delay or silence them. **Turn off** disables background ride alerts separately from calls.
- The regular request timer starts on first delivery to your inbox. A timed admin offer starts when sent. Tap an alert to check the current status and choose whether to accept an offer.
- After a completed ride, you can rate the rider. **Ride history** shows your average and rating count. Open a receipt to see the rider’s current average and edit the stars you gave. Scores refresh automatically while history is visible. Editing a rating replaces the previous score.
- **Matching preferences** lets available drivers share approximate GPS with dispatch and the admin map. The visible dashboard refreshes it every 45 seconds. Positions older than 90 seconds are ignored. Live trip location and arrival estimates are independent choices.
- **Share live location** sends the current position to the booking rider and fleet owner during an assignment. It disappears after one minute without an update and is excluded from public trip links. A route warning needs repeated readings over 500 metres from available road geometry. GPS errors and detours can trigger it. It never calls emergency services for you.
- **Demand heatmap** groups current eligible requests by approximate area. **Driver tools** covers pickup patterns from the driver’s own history, goals, expenses, vehicle maintenance, break and inactivity reminders, decision statistics, and a preferred destination that sorts offers. Personal settings and expense entries are local to this browser. The driver’s SOS control opens emergency actions.
- Where Roam owes the driver money, request a withdrawal and check its status. Admins use **Payments** to verify a payout after transferring the money separately. The existing **Due to Roam** flow handles money owed to the company.

## Admins

- **Leaderboard** ranks drivers by completed bookings, average rider rating or net earnings. Filter by ride category and choose today, this week, this month or all time. Weeks start on Monday in Pakistan. Equal scores share a place. Search preserves each driver's rank. Select a driver to see their all-time details.
- **Ride categories → Operating rules → Edit rules → Offer timers** lets the owner change customer and driver response times independently. Enter 10–600 whole seconds, then select **Review rules → Save rules**. Customers get 60 seconds by default for each driver counteroffer. Drivers get 30 seconds by default for each ride request, renewal or exclusive admin offer. New bookings use the saved settings. Ongoing bookings and existing schedules keep their original timers.
- **Ride categories → Edit → Offer timers** lets the owner set a different customer or driver response time for each category. Each time can follow the fleet default or use a custom value of 10–600 whole seconds. Choose **Use fleet default** to reset either timer independently, then save. The same controls appear under **Add category**.
- **Live rides** shows all active bookings on a searchable map and list. It refreshes every eight seconds while open and labels pickup markers separately from live driver locations.
- The owner can assign an eligible online driver immediately or send an exclusive timed offer. A replacement can take over through arrival, before the trip starts. Until the replacement accepts an offer, the original driver keeps the booking. Reassignment resets the start PIN if enabled and revokes the old sharing link.
- **Accounts → Suspend** supports fixed durations, custom expiry in Pakistan time and manual restoration for both riders and drivers. The server checks the deadline even when the admin panel is closed.
- The owner can create a driver in **Accounts → Register driver**. Drivers sign in separately with the assigned email and password. New drivers retain the existing document review process. Gender is optional on all rider and driver registration forms and stays private.
- Use the owner account to change its password, enable authenticator codes and invite or revoke named team members. Verification staff can review pending documents, support staff handle pending driver reports and finance staff review pending payments and top-ups. The owner controls refunds, payouts, rates, staff and account suspension.
- **Insights** shows a map of opt-in positions, demand by time and pickup area, driver activity, commission and cost estimates, possible anomalies, exports and a rolling log of the latest 200 sign-ins and changes. The log excludes passwords, document files, codes, chat and payment details. It is a recent activity view, not a permanent audit archive. Signals require human review. The forecast compares prior matching weekdays and hours. A fitted trend appears only with enough observations and better historical validation than the average.
- The in-app announcement can target riders, drivers or both. It expires, can be dismissed and normally updates within a minute while the site is open.
- **Ride categories → Operating rules → Edit rules** controls the optional programs below. An empty or zero configuration leaves new programs inactive. Built-in promo codes retain their names and first-ride eligibility. The owner can edit each discount, cap and schedule. Check the full summary before saving. A stale revision requires refreshing the settings.
- **Ride categories → Rewards & promos** lets the owner customize loyalty credits, referral rewards, driver bonuses and each code’s discount and maximum for a single category. Blank amounts follow fleet changes. Zero turns off an individual reward or bonus. Pick **Off** to exclude a promo. **Reset to fleet defaults** removes the category’s overrides after confirmation. Confirmed bookings keep their terms.

| Option | What happens when configured |
| --- | --- |
| Refund percentage | Upholding an eligible paid dispute credits the configured amount to the booking wallet once. A separate owner-approved refund on a paid receipt also prevents a second refund. |
| Tips | Riders can add an optional tip on **Confirm your ride** before requesting. The total follows the ride’s normal payment split. The driver sees the tip on the offer and receipt. The driver receives the booked share after payment. Cancellations carry no tip. Historical wallet tips keep their original split. |
| Loyalty and referrals | Paid bookings earn configured wallet rewards. A qualifying new rider can enter a referral code for the referrer to earn a credit on the first paid personal trip. |
| Driver bonus | A flat extra amount per paid ride appears in driver earnings. |
| Group allowances | The confirmed amount moves from the owner’s available wallet to a group member, up to the per-transfer cap. |
| Rider pass | A one-time wallet purchase gives a 30-day discount via PASS. Choose one code per booking. |
| Driver pass | Admin confirmation of an external payment starts a 30-day commission cap. A lower regular rate stays lower. A replacement driver gets their own rate. Neither pass auto-renews. |
| Pickup prices and coverage | The first matching area applies. Admins can limit pickup coverage, set percentage adjustments and choose PKT peak hours. Peak pricing follows the configured PKT schedule. A pickup area can exempt airport pickups from its adjustment, keeping time and airport charges separate. |
| Custom promotions | Add percentage discounts with caps and optional first-ride eligibility. Choose Every day, Fridays only, 14 August only or Paused for each promotion. Eligibility uses the booking date in Pakistan time. Select Every day to launch a paused campaign, then pause it again when the campaign ends. Roam funds the discount. |

## Operations and limits

- The [backup and recovery guide](scripts/backup/README.md) covers encrypted Blob capture, verification, local recovery and a sample daily schedule. Set up a durable private backup host before enabling recurring capture. PostgreSQL installations need their own database backups plus private document storage.
- SMS verification, reset email delivery, payment processing and automated bank transfers have no live provider configured. Use verified manual payment records. The web app is installable on supported phones. Native Android and iOS binaries are separate work.
- Shared trips, negotiated fares and deliveries have fixed routes. Rentals permit driver-approved route edits within the reserved duration. Repeat schedules and passenger splits use separate regular bookings.
