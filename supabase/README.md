# Switching to secure logins

Do these in order. Between steps 4 and 6 the live site will not work, so pick a quiet time.

1. In the Supabase dashboard, check the project is running. Restore it if it is paused.
2. Back up the `questions`, `exams`, `users` and `results` tables (Table editor, export as CSV).
3. Under Authentication settings, turn **Allow new users to sign up** on and **Confirm email** off.
   New sign-ups get no access until an admin grants it.
4. In the SQL editor, run all of `migrations/001_secure_auth_and_qbank.sql`.
5. Create your admin login: Authentication, Users, Add user. Email `yourname@ammo-assess.local`,
   a new password, auto-confirm ticked. Then run in the SQL editor:

   ```sql
   update public.profiles set role = 'admin' where username = 'yourname';
   ```

6. Deploy the app from the `feat/qbank-secure-auth` branch.
7. Log in and re-create other people's logins on the Users tab. Old passwords do not carry over.

Do not reuse the old admin password: it can be recovered from the git history.

The `gen-questions` skills insert with the public key, so they stop working after step 4 until
they are changed to sign in.
