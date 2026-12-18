import { Fragment, type ReactNode } from "react";
import {
  Body,
  Button,
  Column,
  Container,
  Head,
  Heading,
  Html,
  Img,
  Preview,
  Row,
  Section,
  Tailwind,
  Text,
} from "react-email";
import { barebonesBoxedTailwindConfig } from "./theme";
import { BarebonesFonts } from "./theme-fonts";

export type NdaStatusEmailVariant = "declined" | "voided" | "expired" | "signed";

interface NdaStatusEmailProps {
  variant: NdaStatusEmailVariant;
  organizationName: string;
  recipientName: string;
  ndaTitle: string;
  reference: string;
  actorName?: string | null;
  reason?: string | null;
  actionUrl?: string | null;
  actionLabel?: string | null;
  companyName?: string;
}

interface StatusContent {
  preview: string;
  heading: string;
  /** Continues the "Hi <name>," greeting, so it starts lower case unless it opens with a name. */
  intro: ReactNode;
  outcome: string;
  showReason: boolean;
}

/** Renders user-entered text with its line breaks kept in both HTML and plain text. */
function MultilineText({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return (
    <>
      {lines.map((line, index) => (
        <Fragment key={index}>
          {index > 0 ? <br /> : null}
          {line}
        </Fragment>
      ))}
    </>
  );
}

export function NdaStatusEmail({
  variant,
  organizationName,
  recipientName,
  ndaTitle,
  reference,
  actorName,
  reason,
  actionUrl,
  actionLabel,
  companyName = "Inboundr.co",
}: NdaStatusEmailProps) {
  const orgName = organizationName?.trim() || "";
  const actor = actorName?.trim() || "";
  const greeting = recipientName?.trim() ? `Hi ${recipientName.trim()},` : "Hi,";
  const ref = reference?.trim();
  const reasonText = reason?.trim() || "";
  const buttonUrl = actionUrl?.trim();
  const buttonLabel = actionLabel?.trim();
  const showButton = Boolean(buttonUrl && buttonLabel);

  const docLabel = (
    <>
      <strong>{ndaTitle}</strong>
      {ref ? ` (${ref})` : ""}
    </>
  );

  let content: StatusContent;
  switch (variant) {
    case "declined": {
      const who = actor || "A signer";
      content = {
        preview: `${who} declined to sign ${ndaTitle}`,
        heading: `${who} declined to sign`,
        intro: (
          <>
            {actor || "a signer"} declined to sign {docLabel}.
          </>
        ),
        outcome:
          "This document can no longer be completed. A new signing request is needed if the agreement should go ahead.",
        showReason: true,
      };
      break;
    }
    case "voided": {
      const owner = orgName || actor || "The sender";
      // The caller passes the organization name as the actor when no person is known.
      const by = actor && orgName && actor !== orgName ? `${actor} at ${orgName}` : actor || orgName;
      content = {
        preview: `${owner} voided ${ndaTitle}`,
        heading: `${owner} voided this document`,
        intro: by ? (
          <>
            {by} voided {docLabel}.
          </>
        ) : (
          <>the sender voided {docLabel}.</>
        ),
        outcome:
          "The signing link you received no longer works, and no further action is needed from you.",
        showReason: true,
      };
      break;
    }
    case "expired": {
      content = {
        preview: `${ndaTitle} expired before everyone signed`,
        heading: "This document has expired",
        intro: <>the signing deadline for {docLabel} passed before everyone signed.</>,
        outcome:
          "The document can no longer be signed. If the agreement is still needed, the sender can create a new request.",
        showReason: false,
      };
      break;
    }
    case "signed": {
      const headline = actor ? `${actor} signed ${ndaTitle}` : `New signature on ${ndaTitle}`;
      content = {
        preview: headline,
        heading: headline,
        intro: actor ? (
          <>
            {actor} signed {docLabel}.
          </>
        ) : (
          <>another signer has signed {docLabel}.</>
        ),
        outcome: "You will receive the completed copy by email once everyone has signed.",
        showReason: false,
      };
      break;
    }
  }

  return (
    <Tailwind config={barebonesBoxedTailwindConfig}>
      <Html lang="en">
        <Head>
          <BarebonesFonts />
        </Head>

        <Body className="bg-bg-2 m-0 text-center font-sans">
          <Preview>{content.preview}</Preview>
          <Container className="mobile:mt-0 mx-auto mt-8 w-full max-w-[640px]">
            <Section>
              <Section className="bg-bg mobile:px-2 px-6 py-4">
                <Section className="mb-3 px-6">
                  <Row>
                    <Column className="w-1/2 py-[7px] align-middle">
                      <Img
                        src="https://inboundr.co/logo-black.png"
                        alt=""
                        width={140}
                        className="block"
                      />
                    </Column>
                    <Column align="right" className="w-1/2 py-[7px] align-middle">
                      <Text className="font-13 m-0 text-right font-sans">
                        <span className="text-fg-3">{companyName}</span>
                      </Text>
                    </Column>
                  </Row>
                </Section>

                <Section className="bg-bg-2 mobile:px-6 mobile:py-12 rounded-[8px] px-[40px] py-[64px] text-center">
                  <Img
                    src="https://inboundr.co/mark-black.png"
                    alt="Logo"
                    width={48}
                    className="mx-auto mb-5 block"
                  />
                  <Heading as="h1" className="font-28 text-fg m-0 font-sans">
                    {content.heading}
                  </Heading>
                  <Text className="font-16 text-fg-2 mx-auto mt-6 mb-0 max-w-[420px] text-center font-sans">
                    {greeting} {content.intro}
                  </Text>

                  {content.showReason && reasonText ? (
                    <Section className="mx-auto mt-6 max-w-[420px] rounded-lg bg-bg px-5 py-4 text-left">
                      <Text className="font-13 text-fg m-0 font-sans">
                        <strong>Reason given</strong>
                      </Text>
                      <Text className="font-13 text-fg-2 mt-3 mb-0 font-sans">
                        <MultilineText text={reasonText} />
                      </Text>
                    </Section>
                  ) : null}

                  <Text className="font-16 text-fg-2 mx-auto mt-6 mb-0 max-w-[420px] text-center font-sans">
                    {content.outcome}
                  </Text>

                  {showButton ? (
                    <>
                      <Section className="mt-8 mb-6 text-center">
                        <Button
                          href={buttonUrl}
                          className="bg-fg font-16 text-fg-inverted inline-block rounded-lg px-7 py-4 text-center font-sans leading-6"
                        >
                          {buttonLabel}
                        </Button>
                      </Section>

                      <Text className="font-13 text-fg-3 mx-auto mt-8 mb-0 max-w-[420px] text-center font-sans">
                        If the button does not work, copy and paste this URL into your browser:
                        <br />
                        {buttonUrl}
                      </Text>
                    </>
                  ) : null}
                </Section>

                <Section className="bg-bg">
                  <Row>
                    <Column className="px-6 py-10 text-center">
                      <Text className="font-13 text-fg-3 mx-auto mt-0 mb-8 max-w-[280px] text-center font-sans">
                        Turn inbound into revenue.
                      </Text>
                      <Text className="font-11 text-fg-3 mt-4 mb-5 text-center font-sans">
                        Second Floor, A-48, Sector-67, Noida, Gautam Buddha Nagar
                        <br />
                        Uttar Pradesh, 201301
                      </Text>
                    </Column>
                  </Row>
                </Section>
              </Section>
            </Section>
          </Container>
        </Body>
      </Html>
    </Tailwind>
  );
}

NdaStatusEmail.PreviewProps = {
  actionLabel: "View NDA",
  actionUrl: "https://app.example.com/ndas/6763a1f2c9e4b8a1d2f0e7c3",
  actorName: "Priya Sharma",
  ndaTitle: "Mutual Non-Disclosure Agreement",
  organizationName: "Acme",
  reason: "The term in clause 4 needs to be two years, not five.\nHappy to sign a revised version.",
  recipientName: "Rahul Mehta",
  reference: "NDA-2026-0007",
  variant: "declined",
} satisfies NdaStatusEmailProps;

export default NdaStatusEmail;
