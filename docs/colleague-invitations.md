# Staff-added colleagues

Migration 0057 adds storage for colleagues that No Fries staff add to a customer's organisation (issue #1397).

`dashboard_colleague_invitations` holds one row per colleague: the organisation, the colleague's work email (lower case), the role (`editor` or `viewer`) and a reason code. Staff create rows through the `nofries_colleague_inviter` capability role, which no login holds until the release owner binds it SET-only to the staff login. The database sets the staff subject and the time, fixes the invitation window at 14 days and allows at most 9 live colleagues per organisation (joined, or invited and not yet expired). No organisation, plan or product grant is created: the colleague shares the organisation's existing plan.

The colleague signs up at nofries.nz with that email as usual. Their session finds live, unclaimed rows only for its verified email, then claims one row once, for its own subject, before it expires. The claim must carry an activation record that matches the row, and the organisation's canonical membership must already list that subject as active in exactly the invited role. The session may then insert a revision-0 admission only for a row it has claimed (the 0038 consultant-assignment pattern).

Customers read their organisation's rows for the People list, but never the staff subject, the reason or the staff operation id. Staff, or an organisation session, can cancel or remove a row once; the database records who did it. Reset keeps the rows, because they are the organisation's access rather than working data. Deleting the account removes them.

Rollback: turn off the staff and sign-up controls, revoke every live row through the normal revoke, delete the rows, then run `database/proposals/0057-colleague-invitations-rollback.sql` in one transaction. It refuses a non-empty table or a changed forward checksum.
